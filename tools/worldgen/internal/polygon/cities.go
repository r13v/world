package polygon

import (
	"math"

	"github.com/df-mc/dragonfly/server/world/chunk"
)

const cityBlendMargin = 14

// cityTerraceHeight smoothly blends raw terrain into a flat terrace around each city.
func cityTerraceHeight(wx, wz int, rawY int16, cities []placedLandmark) int16 {
	bestY := rawY
	bestWeight := 0.0

	for _, lm := range cities {
		outer := lm.cityRadius + cityBlendMargin
		dx := wx - lm.x
		dz := wz - lm.z
		if dx < -outer || dx > outer || dz < -outer || dz > outer {
			continue
		}
		dist := math.Hypot(float64(dx), float64(dz))
		if dist <= float64(lm.cityRadius) {
			return lm.groundY
		}
		if dist < float64(outer) {
			t := (dist - float64(lm.cityRadius)) / float64(cityBlendMargin)
			weight := 0.5 * (1.0 + math.Cos(t*math.Pi))
			if weight > bestWeight {
				bestWeight = weight
				blended := float64(rawY)*(1.0-weight) + float64(lm.groundY)*weight
				bestY = int16(math.Round(blended))
			}
		}
	}
	return bestY
}

func filterCities(landmarks []placedLandmark) []placedLandmark {
	cities := make([]placedLandmark, 0, len(landmarks))
	for _, lm := range landmarks {
		if lm.cityStyle != "" && lm.cityRadius > 0 {
			cities = append(cities, lm)
		}
	}
	return cities
}

func chunkCities(cx, cz int, cities []placedLandmark) []placedLandmark {
	cMinX := cx * 16
	cMaxX := cMinX + 15
	cMinZ := cz * 16
	cMaxZ := cMinZ + 15

	var near []placedLandmark
	for _, lm := range cities {
		outer := lm.cityRadius + cityBlendMargin
		if lm.x+outer < cMinX || lm.x-outer > cMaxX || lm.z+outer < cMinZ || lm.z-outer > cMaxZ {
			continue
		}
		near = append(near, lm)
	}
	return near
}

func stampCityInChunk(c *chunk.Chunk, cx, cz int, lm placedLandmark, b blockPalette) {
	if lm.cityStyle == "" || lm.cityRadius <= 0 {
		return
	}
	cMinX := cx * 16
	cMaxX := cMinX + 15
	cMinZ := cz * 16
	cMaxZ := cMinZ + 15
	r := lm.cityRadius
	if lm.x+r < cMinX || lm.x-r > cMaxX || lm.z+r < cMinZ || lm.z-r > cMaxZ {
		return
	}

	set := makeChunkSetter(c, cx, cz)
	groundY := lm.groundY
	isVillage := lm.cityStyle == "village"
	roadBlock := b.stoneBricks
	plazaBlock := b.andesite
	if isVillage {
		roadBlock = b.dirtPath
		plazaBlock = b.cobblestone
	} else if lm.cityStyle == "desert" {
		roadBlock = b.sandstone
		plazaBlock = b.sand
	}

	// 1. Roads: central plaza (r<=10), cardinal boulevards, and ring road (r in 18..20).
	minX := max(cMinX, lm.x-r)
	maxX := min(cMaxX, lm.x+r)
	minZ := max(cMinZ, lm.z-r)
	maxZ := min(cMaxZ, lm.z+r)

	for wx := minX; wx <= maxX; wx++ {
		dx := wx - lm.x
		for wz := minZ; wz <= maxZ; wz++ {
			dz := wz - lm.z
			dist := math.Hypot(float64(dx), float64(dz))
			if dist > float64(r) {
				continue
			}

			isBoulevard := absInt(dx) <= 2 || absInt(dz) <= 2
			isRing := dist >= 18.0 && dist <= 20.5
			isPlaza := dist <= 10.5

			if isPlaza || isBoulevard || isRing {
				blockRID := roadBlock
				if isPlaza && (dx+dz)&1 == 0 {
					blockRID = plazaBlock
				}
				set(wx, groundY, wz, blockRID)
				// Ensure a solid foundation under roads even near coastal bays.
				for dy := int16(1); dy <= 3; dy++ {
					set(wx, groundY-dy, wz, b.stone)
				}
			}

			// Streetlamps every 7 blocks along boulevard curbs.
			if (absInt(dx) == 3 && absInt(dz) >= 12 && absInt(dz)%7 == 0) ||
				(absInt(dz) == 3 && absInt(dx) >= 12 && absInt(dx)%7 == 0) {
				if dist < float64(r-2) {
					if isVillage {
						set(wx, groundY+1, wz, b.oakFence)
						set(wx, groundY+2, wz, b.oakFence)
						set(wx, groundY+3, wz, b.torch)
					} else {
						set(wx, groundY+1, wz, b.stoneBricks)
						set(wx, groundY+2, wz, b.stoneBricks)
						set(wx, groundY+3, wz, b.stoneBricks)
						set(wx, groundY+4, wz, b.seaLantern)
					}
				}
			}
		}
	}

	// Sign pedestal at (lm.x, groundY+1, lm.z+5) for Script API city nameplate sign.
	set(lm.x, groundY+1, lm.z+5, b.stoneBricks)

	// 2. Procedural buildings, village wheat farms & park trees on dense city plots.
	const plotStep = 7
	maxGrid := r / plotStep
	for gx := -maxGrid; gx <= maxGrid; gx++ {
		for gz := -maxGrid; gz <= maxGrid; gz++ {
			px := lm.x + gx*plotStep
			pz := lm.z + gz*plotStep
			dx := px - lm.x
			dz := pz - lm.z
			dist := math.Hypot(float64(dx), float64(dz))
			if dist < 11.5 || dist > float64(r-4) {
				continue
			}
			// Keep main boulevards clear.
			if absInt(dx) <= 4 || absInt(dz) <= 4 {
				continue
			}
			if dist >= 17.0 && dist <= 21.2 {
				continue
			}
			if px+4 < cMinX || px-4 > cMaxX || pz+4 < cMinZ || pz-4 > cMaxZ {
				continue
			}

			h := cityPlotHash(lm.x+gx*17, lm.z+gz*31)
			if isVillage && h%5 == 1 {
				buildVillageFarm(set, px, pz, groundY, b)
			} else if h%6 == 0 {
				buildCityTree(set, px, pz, groundY, b)
			} else {
				buildCityHouse(set, px, pz, groundY, lm.cityStyle, h, dist, b)
			}
		}
	}
}

func buildVillageFarm(set blockSetter, cx, cz int, groundY int16, b blockPalette) {
	for dx := -2; dx <= 2; dx++ {
		for dz := -2; dz <= 2; dz++ {
			if absInt(dx) == 2 || absInt(dz) == 2 {
				set(cx+dx, groundY, cz+dz, b.oakLog)
			} else if dx == 0 && dz == 0 {
				set(cx, groundY, cz, b.water)
			} else {
				set(cx+dx, groundY, cz+dz, b.farmland)
				set(cx+dx, groundY+1, cz+dz, b.wheat)
			}
		}
	}
}

func cityPlotHash(a, b int) int {
	h := a*73856093 ^ b*19349663
	h ^= h >> 13
	h *= 1274126177
	h ^= h >> 16
	if h < 0 {
		h = -h
	}
	return h
}

func buildCityTree(set blockSetter, cx, cz int, groundY int16, b blockPalette) {
	for dx := -2; dx <= 2; dx++ {
		for dz := -2; dz <= 2; dz++ {
			set(cx+dx, groundY, cz+dz, b.grass)
		}
	}
	for dy := int16(1); dy <= 4; dy++ {
		set(cx, groundY+dy, cz, b.oakLog)
	}
	for dx := -2; dx <= 2; dx++ {
		for dz := -2; dz <= 2; dz++ {
			if absInt(dx) == 2 && absInt(dz) == 2 {
				continue
			}
			set(cx+dx, groundY+4, cz+dz, b.oakLeaves)
			set(cx+dx, groundY+5, cz+dz, b.oakLeaves)
		}
	}
	for dx := -1; dx <= 1; dx++ {
		for dz := -1; dz <= 1; dz++ {
			set(cx+dx, groundY+6, cz+dz, b.oakLeaves)
		}
	}
}

func buildCityHouse(
	set blockSetter,
	cx, cz int,
	groundY int16,
	style string,
	h int,
	distFromCenter float64,
	b blockPalette,
) {
	halfW := 2 + (h & 1) // 5x5 or 7x7 footprint
	halfD := 2 + ((h >> 1) & 1)

	var wallRID, trimRID, roofRID uint32
	var height int

	switch style {
	case "village":
		wallRID = b.oakPlanks
		trimRID = b.oakLog
		roofRID = b.cobblestone
		if (h & 1) == 1 {
			roofRID = b.oakPlanks
		}
		height = 3 + (h % 2)
	case "metro":
		walls := []uint32{b.whiteConc, b.grayConc, b.cyanConc, b.stoneBricks}
		wallRID = walls[h%len(walls)]
		trimRID = b.grayConc
		roofRID = b.grayConc
		height = 7 + (h % 8)
		if distFromCenter < 22 {
			height += 3
		}
	case "desert":
		walls := []uint32{b.sandstone, b.orangeTerra, b.whiteConc}
		wallRID = walls[h%len(walls)]
		trimRID = b.sandstone
		roofRID = b.sandstone
		height = 4 + (h % 4)
	case "tropical":
		walls := []uint32{b.whiteConc, b.yellowTerra, b.orangeTerra, b.cyanConc}
		wallRID = walls[h%len(walls)]
		trimRID = b.whiteConc
		roofRID = b.bricks
		height = 4 + (h % 5)
	default: // europe
		walls := []uint32{b.whiteConc, b.bricks, b.sandstone, b.oakPlanks}
		roofs := []uint32{b.bricks, b.redTerra, b.grayConc, b.oakPlanks}
		wallRID = walls[h%len(walls)]
		trimRID = b.stoneBricks
		roofRID = roofs[(h>>2)%len(roofs)]
		height = 4 + (h % 4)
	}

	// Foundation + floor
	for dx := -halfW; dx <= halfW; dx++ {
		for dz := -halfD; dz <= halfD; dz++ {
			set(cx+dx, groundY, cz+dz, trimRID)
			for dy := int16(1); dy <= 3; dy++ {
				set(cx+dx, groundY-dy, cz+dz, b.stone)
			}
		}
	}
	set(cx, groundY, cz, b.seaLantern)

	// Exterior walls with windows and ground-floor doorway
	for dy := 1; dy <= height; dy++ {
		y := groundY + int16(dy)
		for dx := -halfW; dx <= halfW; dx++ {
			for dz := -halfD; dz <= halfD; dz++ {
				onEdgeX := absInt(dx) == halfW
				onEdgeZ := absInt(dz) == halfD
				if !onEdgeX && !onEdgeZ {
					continue
				}
				// Doorway facing south (+Z)
				if dz == halfD && dx == 0 && dy <= 2 {
					continue
				}
				isCorner := onEdgeX && onEdgeZ
				isWindow := !isCorner && dy >= 2 && dy%2 == 0 && ((dx+dz)&1 == 0)
				if style == "metro" && !isCorner && dy >= 2 && dy%2 == 0 {
					isWindow = true
				}
				switch {
				case isCorner:
					set(cx+dx, y, cz+dz, trimRID)
				case isWindow:
					set(cx+dx, y, cz+dz, b.glass)
				default:
					set(cx+dx, y, cz+dz, wallRID)
				}
			}
		}
	}

	// Roof
	roofBase := groundY + int16(height+1)
	if style == "europe" || style == "tropical" || style == "village" {
		// Pitched stepped roof
		steps := min(halfW, halfD)
		for step := 0; step <= steps; step++ {
			ry := roofBase + int16(step)
			for dx := -(halfW - step); dx <= halfW-step; dx++ {
				for dz := -(halfD - step); dz <= halfD-step; dz++ {
					set(cx+dx, ry, cz+dz, roofRID)
				}
			}
		}
	} else {
		// Flat roof with parapet + glowing rooftop marker on tall metro buildings
		for dx := -halfW; dx <= halfW; dx++ {
			for dz := -halfD; dz <= halfD; dz++ {
				set(cx+dx, roofBase, cz+dz, roofRID)
				if absInt(dx) == halfW || absInt(dz) == halfD {
					set(cx+dx, roofBase+1, cz+dz, trimRID)
				}
			}
		}
		if style == "metro" && height >= 10 {
			set(cx, roofBase+1, cz, b.seaLantern)
		}
	}
}
