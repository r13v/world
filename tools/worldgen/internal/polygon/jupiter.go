package polygon

import (
	"fmt"
	"math"

	"github.com/df-mc/dragonfly/server/world"
	"github.com/df-mc/dragonfly/server/world/chunk"
	"github.com/df-mc/dragonfly/server/world/mcdb"

	"github.com/rustam/world/tools/worldgen/internal/config"
)

// JupiterDimID is the default Bedrock 26.x custom dimension ID for world:jupiter.
const JupiterDimID int32 = 1004

const jupiterDeckY int16 = 108

type cloudIsland struct {
	cx, cz int
	y      int16
	radius int
}

var jupiterCloudIslands = []cloudIsland{
	{cx: 42, cz: 0, y: 108, radius: 13},
	{cx: -42, cz: 0, y: 108, radius: 13},
	{cx: 0, cz: 42, y: 108, radius: 13},
	{cx: 0, cz: -42, y: 108, radius: 13},
	{cx: 36, cz: 36, y: 114, radius: 10},
	{cx: -36, cz: -36, y: 114, radius: 10},
	{cx: -36, cz: 36, y: 102, radius: 10},
	{cx: 36, cz: -36, y: 102, radius: 10},
}

func generateJupiter(
	db *mcdb.DB,
	jupiterDim world.Dimension,
	jupiter *config.PlanetDefinition,
	blocks blockPalette,
	biomes biomePalette,
) error {
	minCX := int(math.Floor(jupiter.Bounds.MinX / 16.0))
	maxCX := int(math.Ceil(jupiter.Bounds.MaxX/16.0)) - 1
	minCZ := int(math.Floor(jupiter.Bounds.MinZ / 16.0))
	maxCZ := int(math.Ceil(jupiter.Bounds.MaxZ/16.0)) - 1

	dimRange := jupiterDim.Range()
	minY, err := toInt16(dimRange.Min())
	if err != nil {
		return err
	}
	maxY, err := toInt16(dimRange.Max())
	if err != nil {
		return err
	}

	for cx := minCX; cx <= maxCX; cx++ {
		for cz := minCZ; cz <= maxCZ; cz++ {
			c := chunk.New(world.DefaultBlockRegistry, dimRange)

			// Lower storm cloud bands at y=74 for depth below the floating station.
			for lx := range uint8(16) {
				wx := cx*16 + int(lx)
				for lz := range uint8(16) {
					wz := cz*16 + int(lz)
					band := math.Sin(float64(wz)*0.08 + math.Sin(float64(wx)*0.05)*1.8)
					if band > 0.35 {
						rid := blocks.orangeTerra
						if band > 0.72 {
							rid = blocks.whiteConc
						} else if band < 0.5 {
							rid = blocks.yellowTerra
						}
						c.SetBlock(lx, 74, lz, 0, rid)
					}
					for y := minY; y <= maxY; y += 4 {
						c.SetBiome(lx, y, lz, biomes.savanna)
					}
				}
			}

			stampJupiterCloudCityInChunk(c, cx, cz, blocks)

			c.Compact()
			cx32, err := toInt32(cx)
			if err != nil {
				return err
			}
			cz32, err := toInt32(cz)
			if err != nil {
				return err
			}
			pos := world.ChunkPos{cx32, cz32}
			if err := db.StoreColumn(pos, jupiterDim, &chunk.Column{Chunk: c}); err != nil {
				return fmt.Errorf("store jupiter chunk (%d, %d): %w", cx, cz, err)
			}
		}
	}
	return nil
}

func stampJupiterCloudCityInChunk(c *chunk.Chunk, cx, cz int, b blockPalette) {
	set := makeChunkSetter(c, cx, cz)

	const mainR = 16
	if chunkOverlapsBox(cx, cz, -mainR, mainR, -mainR, mainR) {
		for dx := -mainR; dx <= mainR; dx++ {
			for dz := -mainR; dz <= mainR; dz++ {
				dist := math.Hypot(float64(dx), float64(dz))
				if dist > mainR {
					continue
				}
				hullDepth := int16(math.Round((1.0-dist/float64(mainR))*5.0)) + 1
				for dy := int16(1); dy <= hullDepth; dy++ {
					set(dx, jupiterDeckY-dy, dz, b.grayConc)
				}
				switch {
				case dist >= mainR-1.5:
					set(dx, jupiterDeckY, dz, b.orangeTerra)
					set(dx, jupiterDeckY+1, dz, b.glass)
				case dist < 4.5:
					set(dx, jupiterDeckY, dz, b.cyanConc)
				default:
					set(dx, jupiterDeckY, dz, b.whiteConc)
				}
			}
		}

		// Keep (0, jupiterDeckY, 0) flush so arrivals stand cleanly on the landing deck.
		set(0, jupiterDeckY, 0, b.seaLantern)
		for dx := -8; dx <= 8; dx++ {
			for dz := -8; dz <= 8; dz++ {
				if absInt(dx) <= 2 || absInt(dz) <= 2 {
					continue
				}
				d := math.Hypot(float64(dx), float64(dz))
				if d >= 7.0 && d <= 8.2 {
					for dy := int16(1); dy <= 5; dy++ {
						set(dx, jupiterDeckY+dy, dz, b.glass)
					}
					set(dx, jupiterDeckY+6, dz, b.gold)
				}
			}
		}

		pylons := [][2]int{{13, 0}, {-13, 0}, {0, 13}, {0, -13}}
		for _, p := range pylons {
			for dy := int16(1); dy <= 10; dy++ {
				set(p[0], jupiterDeckY+dy, p[1], b.grayConc)
			}
			set(p[0], jupiterDeckY+11, p[1], b.seaLantern)
		}
	}

	if chunkOverlapsBox(cx, cz, -30, 30, -2, 2) {
		for x := -30; x <= 30; x++ {
			if absInt(x) < mainR-1 {
				continue
			}
			for dz := -1; dz <= 1; dz++ {
				set(x, jupiterDeckY, dz, b.stoneBricks)
			}
			if absInt(x)%6 == 0 {
				set(x, jupiterDeckY+1, -1, b.seaLantern)
				set(x, jupiterDeckY+1, 1, b.seaLantern)
			}
		}
	}
	if chunkOverlapsBox(cx, cz, -2, 2, -30, 30) {
		for z := -30; z <= 30; z++ {
			if absInt(z) < mainR-1 {
				continue
			}
			for dx := -1; dx <= 1; dx++ {
				set(dx, jupiterDeckY, z, b.stoneBricks)
			}
			if absInt(z)%6 == 0 {
				set(-1, jupiterDeckY+1, z, b.seaLantern)
				set(1, jupiterDeckY+1, z, b.seaLantern)
			}
		}
	}

	for _, isl := range jupiterCloudIslands {
		if !chunkOverlapsBox(cx, cz, isl.cx-isl.radius, isl.cx+isl.radius, isl.cz-isl.radius, isl.cz+isl.radius) {
			continue
		}
		for dx := -isl.radius; dx <= isl.radius; dx++ {
			for dz := -isl.radius; dz <= isl.radius; dz++ {
				dist := math.Hypot(float64(dx), float64(dz))
				if dist > float64(isl.radius) {
					continue
				}
				wx := isl.cx + dx
				wz := isl.cz + dz
				depth := int16(math.Round((1.0-dist/float64(isl.radius))*3.0)) + 1
				for dy := int16(1); dy <= depth; dy++ {
					set(wx, isl.y-dy, wz, b.orangeTerra)
				}
				if dist > float64(isl.radius)-2.0 {
					set(wx, isl.y, wz, b.yellowTerra)
				} else {
					set(wx, isl.y, wz, b.whiteConc)
				}
			}
		}
		set(isl.cx, isl.y+1, isl.cz, b.cyanConc)
		set(isl.cx, isl.y+2, isl.cz, b.seaLantern)
	}
}

func chunkOverlapsBox(cx, cz, minX, maxX, minZ, maxZ int) bool {
	cMinX := cx * 16
	cMinZ := cz * 16
	return maxX >= cMinX && minX <= cMinX+15 && maxZ >= cMinZ && minZ <= cMinZ+15
}

func absInt(v int) int {
	if v < 0 {
		return -v
	}
	return v
}
