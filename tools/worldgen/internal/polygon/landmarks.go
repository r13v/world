package polygon

import (
	"github.com/df-mc/dragonfly/server/world/chunk"
)

type placedLandmark struct {
	id         string
	kind       string
	x          int
	z          int
	groundY    int16
	cityStyle  string
	cityRadius int
}

type blockSetter func(wx int, wy int16, wz int, rid uint32)

func makeChunkSetter(c *chunk.Chunk, cx, cz int) blockSetter {
	chunkMinX := cx * 16
	chunkMinZ := cz * 16
	return func(wx int, wy int16, wz int, rid uint32) {
		lx := wx - chunkMinX
		lz := wz - chunkMinZ
		if lx < 0 || lx > 15 || lz < 0 || lz > 15 || wy < -64 || wy > 319 {
			return
		}
		c.SetBlock(uint8(lx&0xf), wy, uint8(lz&0xf), 0, rid)
	}
}

func stampLandmarkInChunk(c *chunk.Chunk, cx, cz int, lm placedLandmark, blocks blockPalette) {
	const maxFootprint = 18
	chunkMinX := cx * 16
	chunkMinZ := cz * 16
	if lm.x+maxFootprint < chunkMinX || lm.x-maxFootprint > chunkMinX+15 ||
		lm.z+maxFootprint < chunkMinZ || lm.z-maxFootprint > chunkMinZ+15 {
		return
	}

	set := makeChunkSetter(c, cx, cz)
	switch lm.kind {
	case "eiffel_tower":
		buildEiffelTower(set, lm.x, lm.z, lm.groundY, blocks)
	case "pyramid":
		buildGreatPyramid(set, lm.x, lm.z, lm.groundY, blocks)
	case "statue_of_liberty":
		buildStatueOfLiberty(set, lm.x, lm.z, lm.groundY, blocks)
	case "tokyo_tower":
		buildTokyoTower(set, lm.x, lm.z, lm.groundY, blocks)
	case "christ_redeemer":
		buildChristRedeemer(set, lm.x, lm.z, lm.groundY, blocks)
	case "sydney_opera":
		buildSydneyOpera(set, lm.x, lm.z, lm.groundY, blocks)
	case "kremlin":
		buildKremlin(set, lm.x, lm.z, lm.groundY, blocks)
	case "triumph_arch":
		buildTriumphArch(set, lm.x, lm.z, lm.groundY, blocks)
	case "clock_tower":
		buildClockTower(set, lm.x, lm.z, lm.groundY, blocks)
	case "colosseum":
		buildColosseum(set, lm.x, lm.z, lm.groundY, blocks)
	case "pagoda":
		buildPagoda(set, lm.x, lm.z, lm.groundY, blocks)
	case "town_fountain":
		buildTownFountain(set, lm.x, lm.z, lm.groundY, blocks)
	case "summit_beacon":
		buildSummitBeacon(set, lm.x, lm.z, lm.groundY, blocks)
	}
}

func fillPlaza(set blockSetter, cx, cz int, groundY int16, radius int, blockRID uint32) {
	for dx := -radius; dx <= radius; dx++ {
		for dz := -radius; dz <= radius; dz++ {
			for y := groundY - 4; y <= groundY; y++ {
				set(cx+dx, y, cz+dz, blockRID)
			}
		}
	}
}

func buildEiffelTower(set blockSetter, cx, cz int, groundY int16, b blockPalette) {
	fillPlaza(set, cx, cz, groundY, 11, b.stoneBricks)
	const height = 46
	for dy := 1; dy <= height; dy++ {
		y := groundY + int16(dy)
		switch {
		case dy <= 14:
			span := 7 - dy/3
			for _, sx := range []int{-span, span} {
				for _, sz := range []int{-span, span} {
					set(cx+sx, y, cz+sz, b.grayConc)
					set(cx+sx, y, cz+sz+(boolSign(sz < 0)), b.andesite)
				}
			}
			if dy == 14 {
				for dx := -span; dx <= span; dx++ {
					for dz := -span; dz <= span; dz++ {
						set(cx+dx, y, cz+dz, b.grayConc)
					}
				}
			}
		case dy <= 28:
			span := 4 - (dy-15)/5
			for _, sx := range []int{-span, span} {
				for _, sz := range []int{-span, span} {
					set(cx+sx, y, cz+sz, b.grayConc)
				}
			}
			if dy == 28 {
				for dx := -span; dx <= span; dx++ {
					for dz := -span; dz <= span; dz++ {
						set(cx+dx, y, cz+dz, b.andesite)
					}
				}
			}
		case dy <= 41:
			for dx := -1; dx <= 1; dx++ {
				for dz := -1; dz <= 1; dz++ {
					if dx == 0 || dz == 0 {
						set(cx+dx, y, cz+dz, b.grayConc)
					}
				}
			}
		case dy < height:
			set(cx, y, cz, b.grayConc)
		default:
			set(cx, y, cz, b.seaLantern)
		}
	}
}

func boolSign(positive bool) int {
	if positive {
		return 1
	}
	return -1
}

func buildGreatPyramid(set blockSetter, cx, cz int, groundY int16, b blockPalette) {
	fillPlaza(set, cx, cz, groundY, 16, b.sandstone)
	const levels = 15
	for dy := 1; dy <= levels; dy++ {
		r := levels - dy
		y := groundY + int16(dy)
		mat := b.sandstone
		if dy >= levels-1 {
			mat = b.gold
		}
		for dx := -r; dx <= r; dx++ {
			for dz := -r; dz <= r; dz++ {
				if dx == -r || dx == r || dz == -r || dz == r || dy >= levels-2 {
					set(cx+dx, y, cz+dz, mat)
				}
			}
		}
	}
	set(cx, groundY+levels+1, cz, b.seaLantern)
}

func buildStatueOfLiberty(set blockSetter, cx, cz int, groundY int16, b blockPalette) {
	fillPlaza(set, cx, cz, groundY, 9, b.stoneBricks)
	// Star pedestal (1..12)
	for dy := 1; dy <= 12; dy++ {
		r := 5
		if dy > 6 {
			r = 4
		}
		for dx := -r; dx <= r; dx++ {
			for dz := -r; dz <= r; dz++ {
				set(cx+dx, groundY+int16(dy), cz+dz, b.stoneBricks)
			}
		}
	}
	// Oxidized copper body (13..28)
	for dy := 13; dy <= 28; dy++ {
		r := 2
		if dy > 22 {
			r = 1
		}
		for dx := -r; dx <= r; dx++ {
			for dz := -r; dz <= r; dz++ {
				set(cx+dx, groundY+int16(dy), cz+dz, b.cyanConc)
			}
		}
	}
	// Crown spikes (29)
	for _, d := range [][2]int{{-2, 0}, {2, 0}, {0, -2}, {0, 2}} {
		set(cx+d[0], groundY+29, cz+d[1], b.cyanConc)
	}
	// Raised torch arm (24..34) + glowing golden torch
	for dy := 24; dy <= 33; dy++ {
		set(cx+2, groundY+int16(dy), cz, b.cyanConc)
	}
	set(cx+2, groundY+34, cz, b.gold)
	set(cx+2, groundY+35, cz, b.seaLantern)
}

func buildTokyoTower(set blockSetter, cx, cz int, groundY int16, b blockPalette) {
	fillPlaza(set, cx, cz, groundY, 10, b.stoneBricks)
	const towerHeight = 45
	for dy := 1; dy <= towerHeight; dy++ {
		y := groundY + int16(dy)
		colorBlock := b.redConc
		if (dy/5)%2 == 1 {
			colorBlock = b.whiteConc
		}
		switch {
		case dy <= 16:
			span := 6 - dy/4
			for _, sx := range []int{-span, span} {
				for _, sz := range []int{-span, span} {
					set(cx+sx, y, cz+sz, colorBlock)
				}
			}
			if dy%4 == 0 {
				for s := -span; s <= span; s++ {
					set(cx+s, y, cz-span, colorBlock)
					set(cx+s, y, cz+span, colorBlock)
					set(cx-span, y, cz+s, colorBlock)
					set(cx+span, y, cz+s, colorBlock)
				}
			}
		case dy <= 20:
			for dx := -3; dx <= 3; dx++ {
				for dz := -3; dz <= 3; dz++ {
					edge := dx == -3 || dx == 3 || dz == -3 || dz == 3
					if dy == 17 || dy == 20 {
						set(cx+dx, y, cz+dz, b.whiteConc)
					} else if edge {
						set(cx+dx, y, cz+dz, b.glass)
					}
				}
			}
		case dy <= 31:
			span := 2 - (dy-21)/6
			for _, sx := range []int{-span, span} {
				for _, sz := range []int{-span, span} {
					set(cx+sx, y, cz+sz, colorBlock)
				}
			}
		case dy <= 34:
			for dx := -2; dx <= 2; dx++ {
				for dz := -2; dz <= 2; dz++ {
					edge := dx == -2 || dx == 2 || dz == -2 || dz == 2
					if dy == 32 || dy == 34 {
						set(cx+dx, y, cz+dz, b.redConc)
					} else if edge {
						set(cx+dx, y, cz+dz, b.glass)
					}
				}
			}
		case dy < towerHeight:
			set(cx, y, cz, colorBlock)
		default:
			set(cx, y, cz, b.seaLantern)
		}
	}
}

func buildChristRedeemer(set blockSetter, cx, cz int, groundY int16, b blockPalette) {
	fillPlaza(set, cx, cz, groundY, 8, b.stoneBricks)
	// Pedestal
	for dy := 1; dy <= 6; dy++ {
		for dx := -3; dx <= 3; dx++ {
			for dz := -3; dz <= 3; dz++ {
				set(cx+dx, groundY+int16(dy), cz+dz, b.stoneBricks)
			}
		}
	}
	// White concrete robe & torso (7..24)
	for dy := 7; dy <= 24; dy++ {
		for dx := -2; dx <= 2; dx++ {
			for dz := -1; dz <= 1; dz++ {
				set(cx+dx, groundY+int16(dy), cz+dz, b.whiteConc)
			}
		}
	}
	// Outstretched arms (20..22, span -12..+12)
	for dy := 20; dy <= 22; dy++ {
		for dx := -12; dx <= 12; dx++ {
			set(cx+dx, groundY+int16(dy), cz, b.whiteConc)
		}
	}
	// Head (25..28) + crown light
	for dy := 25; dy <= 28; dy++ {
		for dx := -1; dx <= 1; dx++ {
			for dz := -1; dz <= 1; dz++ {
				set(cx+dx, groundY+int16(dy), cz+dz, b.whiteConc)
			}
		}
	}
	set(cx, groundY+29, cz, b.seaLantern)
}

func buildSydneyOpera(set blockSetter, cx, cz int, groundY int16, b blockPalette) {
	fillPlaza(set, cx, cz, groundY, 13, b.sandstone)
	// Three iconic stepped white concrete sail shells
	shells := []struct {
		offX, width, height int
	}{
		{offX: -7, width: 5, height: 11},
		{offX: 0, width: 6, height: 15},
		{offX: 7, width: 5, height: 12},
	}
	for _, s := range shells {
		for dy := 1; dy <= s.height; dy++ {
			t := float64(dy) / float64(s.height)
			spanZ := max(1, int(float64(s.width)*(1.0-t*0.7)))
			leanX := dy / 3
			for dz := -spanZ; dz <= spanZ; dz++ {
				set(cx+s.offX+leanX, groundY+int16(dy), cz+dz, b.whiteConc)
				if dy == 1 || dy == 2 {
					set(cx+s.offX+leanX-1, groundY+int16(dy), cz+dz, b.glass)
				}
			}
		}
	}
	set(cx+4, groundY+16, cz, b.seaLantern)
}

func buildKremlin(set blockSetter, cx, cz int, groundY int16, b blockPalette) {
	fillPlaza(set, cx, cz, groundY, 12, b.stoneBricks)
	// Red-brick perimeter wall with crenellations
	const wr = 10
	for s := -wr; s <= wr; s++ {
		for dy := 1; dy <= 5; dy++ {
			if s < -2 || s > 2 {
				set(cx+s, groundY+int16(dy), cz-wr, b.bricks)
				set(cx+s, groundY+int16(dy), cz+wr, b.bricks)
			}
			set(cx-wr, groundY+int16(dy), cz+s, b.bricks)
			set(cx+wr, groundY+int16(dy), cz+s, b.bricks)
		}
		if s%2 == 0 {
			set(cx+s, groundY+6, cz-wr, b.bricks)
			set(cx+s, groundY+6, cz+wr, b.bricks)
			set(cx-wr, groundY+6, cz+s, b.bricks)
			set(cx+wr, groundY+6, cz+s, b.bricks)
		}
	}
	// Central cathedral tower + golden onion dome
	for dy := 1; dy <= 18; dy++ {
		r := 3
		if dy > 10 {
			r = 2
		}
		for dx := -r; dx <= r; dx++ {
			for dz := -r; dz <= r; dz++ {
				set(cx+dx, groundY+int16(dy), cz+dz, b.bricks)
			}
		}
	}
	// Golden dome (19..24) + corner colorful spires
	for dy := 19; dy <= 23; dy++ {
		r := 2
		if dy == 19 || dy == 23 {
			r = 1
		}
		for dx := -r; dx <= r; dx++ {
			for dz := -r; dz <= r; dz++ {
				set(cx+dx, groundY+int16(dy), cz+dz, b.gold)
			}
		}
	}
	set(cx, groundY+24, cz, b.gold)
	set(cx, groundY+25, cz, b.seaLantern)
	for _, corner := range [][2]int{{-4, -4}, {4, -4}, {-4, 4}, {4, 4}} {
		for dy := 1; dy <= 12; dy++ {
			set(cx+corner[0], groundY+int16(dy), cz+corner[1], b.whiteConc)
		}
		dome := b.blueConc
		if (corner[0] > 0) != (corner[1] > 0) {
			dome = b.redConc
		}
		for dx := -1; dx <= 1; dx++ {
			for dz := -1; dz <= 1; dz++ {
				set(cx+corner[0]+dx, groundY+13, cz+corner[1]+dz, dome)
			}
		}
		set(cx+corner[0], groundY+14, cz+corner[1], b.gold)
	}
}

func buildTriumphArch(set blockSetter, cx, cz int, groundY int16, b blockPalette) {
	fillPlaza(set, cx, cz, groundY, 9, b.sandstone)
	// Four granite/sandstone piers creating 3 classical arches
	for dy := int16(1); dy <= 13; dy++ {
		for dx := -7; dx <= 7; dx++ {
			for dz := -2; dz <= 2; dz++ {
				inCenterArch := absInt(dx) <= 2 && dy <= 9
				inSideArch := (absInt(dx) >= 4 && absInt(dx) <= 5) && dy <= 7
				if inCenterArch || inSideArch {
					continue
				}
				rid := b.sandstone
				if dy == 10 || dy == 13 {
					rid = b.whiteConc
				}
				set(cx+dx, groundY+dy, cz+dz, rid)
			}
		}
	}
	for dx := -3; dx <= 3; dx++ {
		set(cx+dx, groundY+14, cz, b.gold)
	}
	set(cx, groundY+15, cz, b.seaLantern)
}

func buildClockTower(set blockSetter, cx, cz int, groundY int16, b blockPalette) {
	fillPlaza(set, cx, cz, groundY, 9, b.stoneBricks)
	for dy := int16(1); dy <= 28; dy++ {
		y := groundY + dy
		for dx := -3; dx <= 3; dx++ {
			for dz := -3; dz <= 3; dz++ {
				if absInt(dx) < 3 && absInt(dz) < 3 && dy < 28 {
					continue
				}
				isClockFace := dy >= 21 && dy <= 25 && (absInt(dx) <= 1 || absInt(dz) <= 1)
				rid := b.sandstone
				if isClockFace {
					rid = b.whiteConc
					if dy == 23 && (dx == 0 || dz == 0) {
						rid = b.gold
					}
				} else if absInt(dx) == 3 && absInt(dz) == 3 {
					rid = b.gold
				}
				set(cx+dx, y, cz+dz, rid)
			}
		}
	}
	for dy := int16(29); dy <= 37; dy++ {
		r := max(0, 3-int(dy-29)/2)
		for dx := -r; dx <= r; dx++ {
			for dz := -r; dz <= r; dz++ {
				set(cx+dx, groundY+dy, cz+dz, b.grayConc)
			}
		}
	}
	set(cx, groundY+38, cz, b.seaLantern)
}

func buildColosseum(set blockSetter, cx, cz int, groundY int16, b blockPalette) {
	fillPlaza(set, cx, cz, groundY, 10, b.sand)
	for dy := int16(1); dy <= 12; dy++ {
		for dx := -10; dx <= 10; dx++ {
			for dz := -8; dz <= 8; dz++ {
				rNorm := float64(dx*dx)/100.0 + float64(dz*dz)/64.0
				if rNorm < 0.56 || rNorm > 1.05 {
					continue
				}
				// Authentic broken upper tier on one side + arched openings
				if dy > 8 && dx > 2 {
					continue
				}
				if (dy == 3 || dy == 7 || dy == 11) && ((dx+dz)&1 == 0) && rNorm > 0.82 {
					continue
				}
				set(cx+dx, groundY+dy, cz+dz, b.sandstone)
			}
		}
	}
	set(cx, groundY+1, cz, b.seaLantern)
}

func buildPagoda(set blockSetter, cx, cz int, groundY int16, b blockPalette) {
	fillPlaza(set, cx, cz, groundY, 9, b.stoneBricks)
	for tier := range 4 {
		baseY := groundY + int16(tier*5+1)
		r := 5 - tier
		for dy := range int16(4) {
			for dx := -r; dx <= r; dx++ {
				for dz := -r; dz <= r; dz++ {
					if absInt(dx) < r && absInt(dz) < r {
						continue
					}
					rid := b.redConc
					if absInt(dx) == r && absInt(dz) == r {
						rid = b.gold
					}
					set(cx+dx, baseY+dy, cz+dz, rid)
				}
			}
		}
		// Overhanging blue roof eaves
		eave := r + 1
		for dx := -eave; dx <= eave; dx++ {
			for dz := -eave; dz <= eave; dz++ {
				set(cx+dx, baseY+4, cz+dz, b.blueConc)
			}
		}
	}
	for dy := int16(21); dy <= 24; dy++ {
		set(cx, groundY+dy, cz, b.gold)
	}
	set(cx, groundY+25, cz, b.seaLantern)
}

func buildTownFountain(set blockSetter, cx, cz int, groundY int16, b blockPalette) {
	fillPlaza(set, cx, cz, groundY, 7, b.stoneBricks)
	for dx := -3; dx <= 3; dx++ {
		for dz := -3; dz <= 3; dz++ {
			if absInt(dx) == 3 || absInt(dz) == 3 {
				set(cx+dx, groundY+1, cz+dz, b.whiteConc)
			} else {
				set(cx+dx, groundY+1, cz+dz, b.water)
			}
		}
	}
	for dy := int16(1); dy <= 5; dy++ {
		set(cx, groundY+dy, cz, b.stoneBricks)
	}
	set(cx, groundY+6, cz, b.seaLantern)
}

func buildSummitBeacon(set blockSetter, cx, cz int, groundY int16, b blockPalette) {
	for dx := -2; dx <= 2; dx++ {
		for dz := -2; dz <= 2; dz++ {
			set(cx+dx, groundY, cz+dz, b.stoneBricks)
		}
	}
	for dy := 1; dy <= 6; dy++ {
		set(cx, groundY+int16(dy), cz, b.gold)
	}
	set(cx, groundY+7, cz, b.seaLantern)
}
