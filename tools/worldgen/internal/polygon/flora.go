package polygon

import (
	"math"

	"github.com/df-mc/dragonfly/server/world/chunk"
)

func floraHash(wx, wz int) int {
	h := wx*374761393 ^ wz*668265263
	h ^= h >> 13
	h *= 1274126177
	h ^= h >> 16
	if h < 0 {
		h = -h
	}
	return h
}

func isNearAnyCity(wx, wz int, cities []placedLandmark) bool {
	for _, lm := range cities {
		r := lm.cityRadius + 3
		dx := wx - lm.x
		dz := wz - lm.z
		if dx >= -r && dx <= r && dz >= -r && dz <= r {
			if math.Hypot(float64(dx), float64(dz)) <= float64(r) {
				return true
			}
		}
	}
	return false
}

// populateChunkFlora adds biome-appropriate forests, grass, flowers, and cacti to an Earth chunk.
func populateChunkFlora(
	c *chunk.Chunk,
	cx, cz int,
	topYGrid *[16][16]int16,
	biomeGrid *[16][16]uint32,
	nearCities []placedLandmark,
	b blockPalette,
	bm biomePalette,
) {
	set := makeChunkSetter(c, cx, cz)

	for lx := range 16 {
		wx := cx*16 + lx
		for lz := range 16 {
			wz := cz*16 + lz
			topY := topYGrid[lx][lz]
			if topY <= SeaLevel || topY > 185 {
				continue
			}
			if len(nearCities) > 0 && isNearAnyCity(wx, wz, nearCities) {
				continue
			}

			bio := biomeGrid[lx][lz]
			h := floraHash(wx, wz)

			// Keep tree canopies cleanly inside the 16x16 chunk so canopies never clip at borders.
			canPlaceTree := lx >= 2 && lx <= 13 && lz >= 2 && lz <= 13

			switch bio {
			case bm.taiga, bm.snowyTaiga:
				if canPlaceTree && h%26 == 0 {
					placeSpruceTree(set, wx, wz, topY, b)
				} else if h%9 == 0 && bio == bm.taiga {
					set(wx, topY+1, wz, b.shortGrass)
				}
			case bm.forest:
				if canPlaceTree && h%24 == 0 {
					placeOakOrBirchTree(set, wx, wz, topY, b.oakLog, b.oakLeaves, h)
				} else if h%7 == 0 {
					set(wx, topY+1, wz, b.shortGrass)
				} else if h%41 == 0 {
					set(wx, topY+1, wz, b.poppy)
				}
			case bm.birchForest:
				if canPlaceTree && h%24 == 0 {
					placeOakOrBirchTree(set, wx, wz, topY, b.birchLog, b.birchLeaves, h)
				} else if h%7 == 0 {
					set(wx, topY+1, wz, b.shortGrass)
				} else if h%37 == 0 {
					set(wx, topY+1, wz, b.dandelion)
				}
			case bm.jungle, bm.bambooJungle:
				if canPlaceTree && h%16 == 0 {
					placeJungleTree(set, wx, wz, topY, b, h)
				} else if h%4 == 0 {
					set(wx, topY+1, wz, b.shortGrass)
				}
			case bm.savanna:
				if canPlaceTree && h%55 == 0 {
					placeAcaciaTree(set, wx, wz, topY, b)
				} else if h%6 == 0 {
					set(wx, topY+1, wz, b.shortGrass)
				}
			case bm.plains, bm.sunflowerPlains:
				if canPlaceTree && h%140 == 0 {
					placeOakOrBirchTree(set, wx, wz, topY, b.oakLog, b.oakLeaves, h)
				} else if h%6 == 0 {
					set(wx, topY+1, wz, b.shortGrass)
				} else if h%29 == 0 {
					if (h>>4)&1 == 0 {
						set(wx, topY+1, wz, b.dandelion)
					} else {
						set(wx, topY+1, wz, b.poppy)
					}
				}
			case bm.desert:
				if canPlaceTree && h%160 == 0 {
					cH := int16(2 + (h & 1))
					for dy := int16(1); dy <= cH; dy++ {
						set(wx, topY+dy, wz, b.cactus)
					}
				}
			}
		}
	}
}

func placeOakOrBirchTree(set blockSetter, wx, wz int, groundY int16, logRID, leavesRID uint32, h int) {
	trunkH := int16(4 + (h % 2))
	for dy := int16(1); dy <= trunkH; dy++ {
		set(wx, groundY+dy, wz, logRID)
	}
	for dx := -2; dx <= 2; dx++ {
		for dz := -2; dz <= 2; dz++ {
			if absInt(dx) == 2 && absInt(dz) == 2 {
				continue
			}
			set(wx+dx, groundY+trunkH, wz+dz, leavesRID)
			set(wx+dx, groundY+trunkH+1, wz+dz, leavesRID)
		}
	}
	for dx := -1; dx <= 1; dx++ {
		for dz := -1; dz <= 1; dz++ {
			set(wx+dx, groundY+trunkH+2, wz+dz, leavesRID)
		}
	}
}

func placeSpruceTree(set blockSetter, wx, wz int, groundY int16, b blockPalette) {
	for dy := int16(1); dy <= 6; dy++ {
		set(wx, groundY+dy, wz, b.spruceLog)
	}
	// Layered pine cone canopy
	for dx := -2; dx <= 2; dx++ {
		for dz := -2; dz <= 2; dz++ {
			if absInt(dx) == 2 && absInt(dz) == 2 {
				continue
			}
			set(wx+dx, groundY+3, wz+dz, b.spruceLeaves)
		}
	}
	for dx := -1; dx <= 1; dx++ {
		for dz := -1; dz <= 1; dz++ {
			set(wx+dx, groundY+4, wz+dz, b.spruceLeaves)
			set(wx+dx, groundY+5, wz+dz, b.spruceLeaves)
		}
	}
	set(wx, groundY+6, wz, b.spruceLeaves)
	set(wx, groundY+7, wz, b.spruceLeaves)
}

func placeJungleTree(set blockSetter, wx, wz int, groundY int16, b blockPalette, h int) {
	trunkH := int16(6 + (h % 4))
	for dy := int16(1); dy <= trunkH; dy++ {
		set(wx, groundY+dy, wz, b.jungleLog)
	}
	for dx := -2; dx <= 2; dx++ {
		for dz := -2; dz <= 2; dz++ {
			set(wx+dx, groundY+trunkH, wz+dz, b.jungleLeaves)
			if absInt(dx)+absInt(dz) <= 2 {
				set(wx+dx, groundY+trunkH+1, wz+dz, b.jungleLeaves)
			}
		}
	}
}

func placeAcaciaTree(set blockSetter, wx, wz int, groundY int16, b blockPalette) {
	for dy := int16(1); dy <= 4; dy++ {
		set(wx, groundY+dy, wz, b.acaciaLog)
	}
	for dx := -2; dx <= 2; dx++ {
		for dz := -2; dz <= 2; dz++ {
			set(wx+dx, groundY+5, wz+dz, b.acaciaLeaves)
			if absInt(dx) <= 1 && absInt(dz) <= 1 {
				set(wx+dx, groundY+6, wz+dz, b.acaciaLeaves)
			}
		}
	}
}
