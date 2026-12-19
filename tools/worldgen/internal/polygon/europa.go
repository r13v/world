package polygon

import (
	"fmt"
	"math"

	"github.com/df-mc/dragonfly/server/world"
	"github.com/df-mc/dragonfly/server/world/chunk"

	"github.com/rustam/world/tools/worldgen/internal/config"
)

// EuropaDimID is the default Bedrock 26.x custom dimension ID for world:europa.
const EuropaDimID int32 = 1006

const (
	europaOceanFloorY int16 = 48
	europaOceanTopY   int16 = 66
)

// EuropaSurfaceY computes deterministic cracked icy crust elevation on Europa.
func EuropaSurfaceY(x, z int) (y int16, isLinea bool) {
	fx, fz := float64(x), float64(z)
	// Gentle icy plains with frost ridges.
	h := 74.0 + 2.2*math.Sin(fx*0.04)*math.Cos(fz*0.045) + 1.2*math.Sin(fx*0.11-fz*0.08)

	// Iconic intersecting reddish-brown Europa tectonic lineae cracks.
	c1 := math.Abs(math.Sin(fx*0.032 + fz*0.046 + math.Sin(fz*0.02)*1.5))
	c2 := math.Abs(math.Sin(fx*0.038 - fz*0.031 + math.Cos(fx*0.025)*1.4))
	if c1 < 0.085 || c2 < 0.075 {
		isLinea = true
		h -= 2.5
	}

	// Flatten central research base site near (0, 0).
	if math.Hypot(fx, fz) < 15 {
		isLinea = false
		h = 74.0
	}

	val := min(max(int(math.Round(h)), 69), 84)
	return int16(val), isLinea
}

func generateEuropa(
	db columnStore,
	europaDim world.Dimension,
	europa *config.PlanetDefinition,
	blocks blockPalette,
	biomes biomePalette,
) error {
	minCX := int(math.Floor(europa.Bounds.MinX / 16.0))
	maxCX := int(math.Ceil(europa.Bounds.MaxX/16.0)) - 1
	minCZ := int(math.Floor(europa.Bounds.MinZ / 16.0))
	maxCZ := int(math.Ceil(europa.Bounds.MaxZ/16.0)) - 1

	dimRange := europaDim.Range()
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

			for lx := range uint8(16) {
				wx := cx*16 + int(lx)
				for lz := range uint8(16) {
					wz := cz*16 + int(lz)
					surfaceY, isLinea := EuropaSurfaceY(wx, wz)

					// Bedrock + deep rocky seafloor beneath the subsurface ocean.
					c.SetBlock(lx, 42, lz, 0, blocks.bedrock)
					for y := int16(43); y <= europaOceanFloorY; y++ {
						rid := blocks.basalt
						if y == europaOceanFloorY && (wx*wx+wz*wz)%37 == 0 {
							rid = blocks.seaLantern
						} else if y >= 45 && y <= 47 && absInt(wx*31+int(y)*17+wz*13)%29 == 0 {
							rid = blocks.lunarTitaniumOre
						}
						c.SetBlock(lx, y, lz, 0, rid)
					}

					// Glowing subsurface alien ocean (y = 49..66).
					for y := europaOceanFloorY + 1; y <= europaOceanTopY; y++ {
						c.SetBlock(lx, y, lz, 0, blocks.water)
					}

					// Cracked icy crust above the ocean (y = 67..surfaceY).
					for y := europaOceanTopY + 1; y <= surfaceY; y++ {
						var rid uint32
						switch {
						case y == surfaceY && isLinea:
							if (wx+wz)%2 == 0 {
								rid = blocks.redTerra
							} else {
								rid = blocks.orangeTerra
							}
						case y == surfaceY && (wx*3+wz*5)%7 == 0:
							rid = blocks.snow
						case y >= surfaceY-1:
							rid = blocks.packedIce
						default:
							rid = blocks.blueIce
						}
						c.SetBlock(lx, y, lz, 0, rid)
					}

					for y := minY; y <= maxY; y += 4 {
						c.SetBiome(lx, y, lz, biomes.frozenOcean)
					}
				}
			}

			stampEuropaIceBaseInChunk(c, cx, cz, blocks)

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
			if err := db.StoreColumn(pos, europaDim, &chunk.Column{Chunk: c}); err != nil {
				return fmt.Errorf("store europa chunk (%d, %d): %w", cx, cz, err)
			}
		}
	}
	return nil
}

func stampEuropaIceBaseInChunk(c *chunk.Chunk, cx, cz int, b blockPalette) {
	if !chunkOverlapsBox(cx, cz, -12, 12, -12, 12) {
		return
	}
	set := makeChunkSetter(c, cx, cz)
	const baseY int16 = 74

	// Flush landing pad + glass observation dome around (0, 74, 0).
	for dx := -9; dx <= 9; dx++ {
		for dz := -9; dz <= 9; dz++ {
			dist := math.Hypot(float64(dx), float64(dz))
			if dist > 9.3 {
				continue
			}
			switch {
			case dist >= 8.2:
				set(dx, baseY, dz, b.cyanConc)
			case dx == 0 || dz == 0:
				set(dx, baseY, dz, b.seaLantern)
			default:
				set(dx, baseY, dz, b.whiteConc)
			}
			// Open glass dome shell with north/south airlock doorways.
			for dy := int16(1); dy <= 6; dy++ {
				domeDist := math.Hypot(float64(dx), math.Hypot(float64(dy), float64(dz)))
				if dy <= 2 && absInt(dx) <= 1 && dist >= 7.5 {
					set(dx, baseY+dy, dz, b.air)
				} else if domeDist >= 8.2 && domeDist <= 9.2 {
					set(dx, baseY+dy, dz, b.glass)
				}
			}
		}
	}
	set(0, baseY, 0, b.seaLantern)

	// Subsurface ocean diving shaft at (5, z=0) cutting cleanly through the ice crust to y=60!
	for dx := 4; dx <= 6; dx++ {
		for dz := -1; dz <= 1; dz++ {
			isCenter := dx == 5 && dz == 0
			for y := europaOceanTopY + 1; y <= baseY; y++ {
				if isCenter {
					set(dx, y, dz, b.water)
				} else {
					set(dx, y, dz, b.glass)
				}
			}
			if !isCenter && (dx == 4 || dx == 6) && (dz == -1 || dz == 1) {
				set(dx, baseY+1, dz, b.seaLantern)
			}
		}
	}
	// Glowing underwater beacon ring at ocean floor below the shaft.
	for dx := 3; dx <= 7; dx++ {
		for dz := -2; dz <= 2; dz++ {
			set(dx, europaOceanFloorY, dz, b.seaLantern)
		}
	}
}
