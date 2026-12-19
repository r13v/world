package polygon

import (
	"fmt"
	"math"
	"sync"
	"time"

	"github.com/df-mc/dragonfly/server/block/cube"
	"github.com/df-mc/dragonfly/server/world"
	"github.com/df-mc/dragonfly/server/world/chunk"
	"github.com/df-mc/dragonfly/server/world/mcdb"

	"github.com/rustam/world/tools/worldgen/internal/config"
)

// MarsDimID is the Bedrock 26.x custom dimension ID for world:mars.
const MarsDimID int32 = 1002

type marsDimension struct{}

func (marsDimension) Range() cube.Range                 { return cube.Range{-64, 319} }
func (marsDimension) WaterEvaporates() bool             { return true }
func (marsDimension) LavaSpreadDuration() time.Duration { return time.Second }
func (marsDimension) WeatherCycle() bool                { return false }
func (marsDimension) TimeCycle() bool                   { return true }

var (
	registerMarsOnce sync.Once
	marsDimInstance  = marsDimension{}
)

func ensureMarsDimensionRegistered() error {
	var regErr error
	registerMarsOnce.Do(func() {
		if _, ok := world.DimensionByID(int(MarsDimID)); ok {
			return
		}
		regErr = world.RegisterDimension(int(MarsDimID), "world:mars", marsDimInstance)
	})
	return regErr
}

// MarsSurfaceY computes realistic Martian elevation: rusty plains, Olympus Mons shield volcano,
// Valles Marineris canyon, and impact craters.
func MarsSurfaceY(x, z int) int16 {
	fx, fz := float64(x), float64(z)
	// Base red plains with gentle dune ridges
	h := 76.0 + 4.0*math.Sin(fx*0.025)*math.Cos(fz*0.03) + 2.0*math.Sin(fx*0.08-fz*0.06)

	// Olympus Mons giant shield volcano in the northwest quadrant (-68, -58)
	dOlympus := math.Hypot(fx+68, fz+58)
	if dOlympus < 52 {
		t := 1.0 - dOlympus/52.0
		h += 58.0 * t * t
		// Summit caldera depression
		if dOlympus < 9 {
			h -= 10.0 * (1.0 - dOlympus/9.0)
		}
	}

	// Valles Marineris rift canyon running roughly east-west at z ~ 48
	canyonDist := math.Abs(fz - (48.0 + 6.0*math.Sin(fx*0.04)))
	if canyonDist < 16 && fx > -90 && fx < 95 {
		t := 1.0 - canyonDist/16.0
		h -= 24.0 * t * t
	}

	// Martian impact craters
	type crater struct {
		cx, cz, r, depth float64
	}
	craters := []crater{
		{cx: 55, cz: -45, r: 24, depth: 9},
		{cx: -40, cz: 15, r: 16, depth: 6},
		{cx: 75, cz: 10, r: 18, depth: 7},
		{cx: -78, cz: 78, r: 20, depth: 7},
	}
	for _, c := range craters {
		d := math.Hypot(fx-c.cx, fz-c.cz)
		if d < c.r {
			t := d / c.r
			h -= c.depth * (1.0 - t*t)
		} else if d < c.r*1.25 {
			t := (d - c.r) / (c.r * 0.25)
			h += (c.depth * 0.25) * math.Sin(t*math.Pi)
		}
	}

	val := min(max(int(math.Round(h)), 40), 170)
	return int16(val)
}

func generateMars(
	db *mcdb.DB,
	mars *config.PlanetDefinition,
	blocks blockPalette,
	biomes biomePalette,
) error {
	minCX := int(math.Floor(mars.Bounds.MinX / 16.0))
	maxCX := int(math.Ceil(mars.Bounds.MaxX/16.0)) - 1
	minCZ := int(math.Floor(mars.Bounds.MinZ / 16.0))
	maxCZ := int(math.Ceil(mars.Bounds.MaxZ/16.0)) - 1

	dimRange := marsDimInstance.Range()
	minY, err := toInt16(dimRange.Min())
	if err != nil {
		return err
	}
	maxY, err := toInt16(dimRange.Max())
	if err != nil {
		return err
	}

	baseY := MarsSurfaceY(0, 0)

	for cx := minCX; cx <= maxCX; cx++ {
		for cz := minCZ; cz <= maxCZ; cz++ {
			c := chunk.New(world.DefaultBlockRegistry, dimRange)

			for lx := range uint8(16) {
				wx := cx*16 + int(lx)
				for lz := range uint8(16) {
					wz := cz*16 + int(lz)
					topY := MarsSurfaceY(wx, wz)

					c.SetBlock(lx, minY, lz, 0, blocks.bedrock)
					for y := minY + 1; y <= topY; y++ {
						var rid uint32
						switch {
						case y == topY:
							if wz < int(mars.Bounds.MinZ)+10 {
								// Martian northern polar frost
								rid = blocks.snow
							} else if (wx*19+wz*37)&7 == 0 {
								rid = blocks.orangeTerra
							} else {
								rid = blocks.redSand
							}
						case y >= topY-4:
							rid = blocks.redSandstone
						case y >= topY-10:
							rid = blocks.redTerra
						default:
							rid = blocks.stone
						}
						c.SetBlock(lx, y, lz, 0, rid)
					}

					for y := minY; y <= maxY; y += 4 {
						c.SetBiome(lx, y, lz, biomes.badlands)
					}
				}
			}

			stampAresOutpostInChunk(c, cx, cz, baseY, blocks)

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
			if err := db.StoreColumn(pos, marsDimInstance, &chunk.Column{Chunk: c}); err != nil {
				return fmt.Errorf("store mars chunk (%d, %d): %w", cx, cz, err)
			}
		}
	}
	return nil
}

func stampAresOutpostInChunk(c *chunk.Chunk, cx, cz int, groundY int16, b blockPalette) {
	const r = 9
	chunkMinX := cx * 16
	chunkMinZ := cz * 16
	if r < chunkMinX || -r > chunkMinX+15 || r < chunkMinZ || -r > chunkMinZ+15 {
		return
	}
	set := makeChunkSetter(c, cx, cz)

	// Landing platform + habitat foundation
	for dx := -6; dx <= 6; dx++ {
		for dz := -6; dz <= 6; dz++ {
			for y := groundY - 3; y <= groundY; y++ {
				set(dx, y, dz, b.stoneBricks)
			}
		}
	}
	// Glass biodome habitat (radius 5)
	for dx := -5; dx <= 5; dx++ {
		for dz := -5; dz <= 5; dz++ {
			for dy := 1; dy <= 5; dy++ {
				dist := math.Sqrt(float64(dx*dx + dy*dy + dz*dz))
				if dist >= 4.2 && dist <= 5.2 {
					if dy == 1 {
						set(dx, groundY+int16(dy), dz, b.whiteConc)
					} else {
						set(dx, groundY+int16(dy), dz, b.glass)
					}
				}
			}
		}
	}
	// Interior beacon + comms tower
	set(0, groundY+1, 0, b.seaLantern)
	for dy := 1; dy <= 11; dy++ {
		set(6, groundY+int16(dy), 6, b.grayConc)
	}
	set(6, groundY+12, 6, b.seaLantern)
}
