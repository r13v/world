package polygon

import (
	"fmt"
	"math"

	"github.com/df-mc/dragonfly/server/world"
	"github.com/df-mc/dragonfly/server/world/chunk"
	"github.com/df-mc/dragonfly/server/world/mcdb"

	"github.com/rustam/world/tools/worldgen/internal/config"
)

// VenusDimID is the default Bedrock 26.x custom dimension ID for world:venus.
const VenusDimID int32 = 1003

const venusLavaLevel int16 = 66

// VenusSurfaceY computes volcanic basalt plateaus, calderas, and lava basins on Venus.
func VenusSurfaceY(x, z int) int16 {
	fx, fz := float64(x), float64(z)
	h := 74.0 +
		9.0*math.Sin(fx*0.032+fz*0.018) +
		6.0*math.Cos(fx*0.022-fz*0.038) +
		3.0*math.Sin(fx*0.09+fz*0.07)

	// Keep the central Venera Dome outpost high above lava level.
	dCenter := math.Hypot(fx, fz)
	if dCenter < 24 {
		t := 1.0 - dCenter/24.0
		h = max(h, 78.0+4.0*t)
	}

	// Maxwell Montes volcanic cone in northeast (+62, -52).
	dVolcano := math.Hypot(fx-62, fz+52)
	if dVolcano < 36 {
		t := 1.0 - dVolcano/36.0
		h += 44.0 * t * t
		if dVolcano < 7 {
			h -= 18.0 * (1.0 - dVolcano/7.0)
		}
	}

	// Lava rift caldera in southwest (-54, +48).
	dBasin := math.Hypot(fx+54, fz-48)
	if dBasin < 32 {
		t := 1.0 - dBasin/32.0
		h -= 16.0 * t * t
	}

	val := min(max(int(math.Round(h)), 48), 150)
	return int16(val)
}

func generateVenus(
	db *mcdb.DB,
	venusDim world.Dimension,
	venus *config.PlanetDefinition,
	blocks blockPalette,
	biomes biomePalette,
) error {
	minCX := int(math.Floor(venus.Bounds.MinX / 16.0))
	maxCX := int(math.Ceil(venus.Bounds.MaxX/16.0)) - 1
	minCZ := int(math.Floor(venus.Bounds.MinZ / 16.0))
	maxCZ := int(math.Ceil(venus.Bounds.MaxZ/16.0)) - 1

	dimRange := venusDim.Range()
	minY, err := toInt16(dimRange.Min())
	if err != nil {
		return err
	}
	maxY, err := toInt16(dimRange.Max())
	if err != nil {
		return err
	}

	baseY := VenusSurfaceY(0, 0)

	for cx := minCX; cx <= maxCX; cx++ {
		for cz := minCZ; cz <= maxCZ; cz++ {
			c := chunk.New(world.DefaultBlockRegistry, dimRange)

			for lx := range uint8(16) {
				wx := cx*16 + int(lx)
				for lz := range uint8(16) {
					wz := cz*16 + int(lz)
					topY := VenusSurfaceY(wx, wz)

					c.SetBlock(lx, minY, lz, 0, blocks.bedrock)
					for y := minY + 1; y <= topY; y++ {
						var rid uint32
						switch {
						case y >= topY-8 && y <= topY-1 && isOreVein(wx, int(y), wz, 303):
							rid = blocks.venusSulfurOre
						case y == topY && (wx*13+wz*29)&15 == 0:
							rid = blocks.yellowTerra
						case y == topY && (wx+wz)&3 == 0:
							rid = blocks.blackstone
						case y >= topY-4:
							rid = blocks.basalt
						default:
							rid = blocks.blackstone
						}
						c.SetBlock(lx, y, lz, 0, rid)
					}

					if topY < venusLavaLevel {
						for y := topY + 1; y <= venusLavaLevel; y++ {
							c.SetBlock(lx, y, lz, 0, blocks.lava)
						}
					}

					for y := minY; y <= maxY; y += 4 {
						c.SetBiome(lx, y, lz, biomes.badlands)
					}
				}
			}

			stampVeneraDomeInChunk(c, cx, cz, baseY, blocks)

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
			if err := db.StoreColumn(pos, venusDim, &chunk.Column{Chunk: c}); err != nil {
				return fmt.Errorf("store venus chunk (%d, %d): %w", cx, cz, err)
			}
		}
	}
	return nil
}

func stampVeneraDomeInChunk(c *chunk.Chunk, cx, cz int, groundY int16, b blockPalette) {
	const r = 9
	chunkMinX := cx * 16
	chunkMinZ := cz * 16
	if r < chunkMinX || -r > chunkMinX+15 || r < chunkMinZ || -r > chunkMinZ+15 {
		return
	}
	set := makeChunkSetter(c, cx, cz)

	for dx := -6; dx <= 6; dx++ {
		for dz := -6; dz <= 6; dz++ {
			for y := groundY - 3; y <= groundY; y++ {
				set(dx, y, dz, b.blackstone)
			}
		}
	}
	for dx := -5; dx <= 5; dx++ {
		for dz := -5; dz <= 5; dz++ {
			for dy := 1; dy <= 5; dy++ {
				dist := math.Sqrt(float64(dx*dx + dy*dy + dz*dz))
				if dist >= 4.2 && dist <= 5.2 {
					if dy == 1 {
						set(dx, groundY+int16(dy), dz, b.gold)
					} else {
						set(dx, groundY+int16(dy), dz, b.glass)
					}
				}
			}
		}
	}
	set(0, groundY+1, 0, b.seaLantern)
	for dy := 1; dy <= 12; dy++ {
		set(-6, groundY+int16(dy), -6, b.yellowTerra)
	}
	set(-6, groundY+13, -6, b.seaLantern)
}
