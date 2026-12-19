package polygon

import (
	"fmt"
	"math"

	"github.com/df-mc/dragonfly/server/world"
	"github.com/df-mc/dragonfly/server/world/chunk"

	"github.com/rustam/world/tools/worldgen/internal/config"
)

// SaturnDimID is the default Bedrock 26.x custom dimension ID for world:saturn.
const SaturnDimID int32 = 1005

const saturnDeckY int16 = 100

type ringAsteroid struct {
	cx, cz int
	cy     int16
	rx, rz int
	ry     int16
	icy    bool
	ore    bool
}

func buildSaturnAsteroids() []ringAsteroid {
	var list []ringAsteroid
	// Inner dense ice-crystal ring (r ~ 34..56) and outer golden rock/ice ring (r ~ 72..108).
	specs := []struct {
		count int
		minR  float64
		maxR  float64
		icy   bool
	}{
		{count: 26, minR: 32, maxR: 56, icy: true},
		{count: 34, minR: 70, maxR: 110, icy: false},
	}

	idx := 0
	for _, sp := range specs {
		for i := range sp.count {
			idx++
			angle := (float64(i)/float64(sp.count))*math.Pi*2 + float64(idx%5)*0.11
			t := math.Mod(float64(idx*37), 10.0) / 10.0
			r := sp.minR + (sp.maxR-sp.minR)*t
			cx := int(math.Round(math.Cos(angle) * r))
			cz := int(math.Round(math.Sin(angle) * r))
			cy := saturnDeckY + int16((idx%9)-4)*2
			rx := 4 + (idx % 4)
			ry := int16(2 + (idx % 3))
			rz := 4 + ((idx + 2) % 4)
			list = append(list, ringAsteroid{
				cx:  cx,
				cz:  cz,
				cy:  cy,
				rx:  rx,
				ry:  ry,
				rz:  rz,
				icy: sp.icy || idx%3 == 0,
				ore: idx%4 == 0,
			})
		}
	}
	return list
}

func generateSaturn(
	db columnStore,
	saturnDim world.Dimension,
	saturn *config.PlanetDefinition,
	blocks blockPalette,
	biomes biomePalette,
) error {
	minCX := int(math.Floor(saturn.Bounds.MinX / 16.0))
	maxCX := int(math.Ceil(saturn.Bounds.MaxX/16.0)) - 1
	minCZ := int(math.Floor(saturn.Bounds.MinZ / 16.0))
	maxCZ := int(math.Ceil(saturn.Bounds.MaxZ/16.0)) - 1

	dimRange := saturnDim.Range()
	minY, err := toInt16(dimRange.Min())
	if err != nil {
		return err
	}
	maxY, err := toInt16(dimRange.Max())
	if err != nil {
		return err
	}

	asteroids := buildSaturnAsteroids()

	for cx := minCX; cx <= maxCX; cx++ {
		for cz := minCZ; cz <= maxCZ; cz++ {
			c := chunk.New(world.DefaultBlockRegistry, dimRange)

			// Distant glowing ring dust wisps far below at y=68 for depth perception.
			for lx := range uint8(16) {
				wx := cx*16 + int(lx)
				for lz := range uint8(16) {
					wz := cz*16 + int(lz)
					r := math.Hypot(float64(wx), float64(wz))
					if (r > 26 && r < 58) || (r > 70 && r < 114) {
						wisp := math.Sin(float64(wx)*0.19+float64(wz)*0.13) * math.Cos(r*0.27)
						if wisp > 0.78 {
							c.SetBlock(lx, 68, lz, 0, blocks.sandstone)
						}
					}
					for y := minY; y <= maxY; y += 4 {
						c.SetBiome(lx, y, lz, biomes.stonyPeaks)
					}
				}
			}

			stampSaturnAsteroidsInChunk(c, cx, cz, asteroids, blocks)
			stampSaturnRingStationInChunk(c, cx, cz, blocks)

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
			if err := db.StoreColumn(pos, saturnDim, &chunk.Column{Chunk: c}); err != nil {
				return fmt.Errorf("store saturn chunk (%d, %d): %w", cx, cz, err)
			}
		}
	}
	return nil
}

func stampSaturnAsteroidsInChunk(c *chunk.Chunk, cx, cz int, asteroids []ringAsteroid, b blockPalette) {
	set := makeChunkSetter(c, cx, cz)
	for _, a := range asteroids {
		if !chunkOverlapsBox(cx, cz, a.cx-a.rx, a.cx+a.rx, a.cz-a.rz, a.cz+a.rz) {
			continue
		}
		for dx := -a.rx; dx <= a.rx; dx++ {
			for dz := -a.rz; dz <= a.rz; dz++ {
				for dy := -a.ry; dy <= a.ry; dy++ {
					nx := float64(dx) / float64(a.rx)
					ny := float64(dy) / float64(a.ry)
					nz := float64(dz) / float64(a.rz)
					d2 := nx*nx + ny*ny + nz*nz
					if d2 > 1.0 {
						continue
					}
					wx := a.cx + dx
					wy := a.cy + dy
					wz := a.cz + dz

					var rid uint32
					switch {
					case a.ore && d2 < 0.28 && (wx+wz)%3 == 0:
						rid = b.lunarTitaniumOre
					case a.icy && dy >= 0:
						if (wx+wz)%4 == 0 {
							rid = b.blueIce
						} else {
							rid = b.packedIce
						}
					case a.icy:
						rid = b.quartz
					case dy == a.ry && d2 < 0.35:
						rid = b.gold
					default:
						rid = b.sandstone
					}
					set(wx, wy, wz, rid)
				}
			}
		}
		// Add a glowing crystal beacon atop larger ring rocks so players can spot parkour targets.
		if a.rx >= 6 {
			set(a.cx, a.cy+a.ry+1, a.cz, b.seaLantern)
		}
	}
}

func stampSaturnRingStationInChunk(c *chunk.Chunk, cx, cz int, b blockPalette) {
	set := makeChunkSetter(c, cx, cz)
	const deckR = 13

	if chunkOverlapsBox(cx, cz, -deckR, deckR, -deckR, deckR) {
		for dx := -deckR; dx <= deckR; dx++ {
			for dz := -deckR; dz <= deckR; dz++ {
				dist := math.Hypot(float64(dx), float64(dz))
				if dist > deckR {
					continue
				}
				set(dx, saturnDeckY-1, dz, b.grayConc)
				switch {
				case dist >= deckR-1.3:
					set(dx, saturnDeckY, dz, b.gold)
					if absInt(dx) > 2 && absInt(dz) > 2 {
						set(dx, saturnDeckY+1, dz, b.glass)
					}
				case dist < 3.5:
					set(dx, saturnDeckY, dz, b.cyanConc)
				case dx == 0 || dz == 0:
					set(dx, saturnDeckY, dz, b.seaLantern)
				default:
					set(dx, saturnDeckY, dz, b.quartz)
				}
			}
		}
		// Keep (0, saturnDeckY, 0) flush so arrivals stand cleanly on the landing pad.
		set(0, saturnDeckY, 0, b.seaLantern)

		// Four golden ring-observation pylons.
		for _, p := range [][2]int{{10, 0}, {-10, 0}, {0, 10}, {0, -10}} {
			for dy := int16(1); dy <= 7; dy++ {
				set(p[0], saturnDeckY+dy, p[1], b.quartz)
			}
			set(p[0], saturnDeckY+8, p[1], b.seaLantern)
		}
	}

	// Short stepping-stone walkways out toward the inner asteroid ring.
	if chunkOverlapsBox(cx, cz, -30, 30, -2, 2) {
		for x := -30; x <= 30; x++ {
			if absInt(x) < deckR || absInt(x)%5 == 0 {
				continue
			}
			set(x, saturnDeckY, 0, b.packedIce)
			set(x, saturnDeckY, -1, b.quartz)
			set(x, saturnDeckY, 1, b.quartz)
		}
	}
}
