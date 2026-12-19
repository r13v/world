// Package polygon generates the M3 mini-polygon world (real Earth region + Tokyo Tower + cratered Moon).
package polygon

import (
	"archive/zip"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"io/fs"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/df-mc/dragonfly/server/block"
	"github.com/df-mc/dragonfly/server/block/cube"
	"github.com/df-mc/dragonfly/server/item"
	"github.com/df-mc/dragonfly/server/world"
	"github.com/df-mc/dragonfly/server/world/biome"
	"github.com/df-mc/dragonfly/server/world/chunk"
	"github.com/df-mc/dragonfly/server/world/mcdb"
	"github.com/df-mc/goleveldb/leveldb"
	"github.com/sandertv/gophertunnel/minecraft/nbt"

	"github.com/rustam/world/tools/worldgen/internal/config"
	"github.com/rustam/world/tools/worldgen/internal/dem"
)

const (
	// SeaLevel is Earth's ocean surface Y level.
	SeaLevel int16 = 62

	// MoonDimID is the Bedrock 26.x custom dimension ID for world:moon.
	MoonDimID int32 = 1000
	// OrbitDimID is the Bedrock 26.x custom dimension ID for world:orbit.
	OrbitDimID int32 = 1001

	// TokyoTowerLat is the latitude of Tokyo Tower.
	TokyoTowerLat = 35.6586
	// TokyoTowerLon is the longitude of Tokyo Tower.
	TokyoTowerLon = 139.7454

	// BehaviorPackUUID matches addon/packs/BP/manifest.json.
	BehaviorPackUUID = "98991973-fb17-450f-a372-a70e0cf752f3"
	// ResourcePackUUID matches addon/packs/RP/manifest.json.
	ResourcePackUUID = "f4df435d-65bf-4b2d-af54-9a53303e8ed9"
)

// Options configures M3 mini-polygon generation.
type Options struct {
	WorldName       string
	WorldDir        string
	OutputZip       string
	PreviewPNG      string
	BehaviorPackDir string
	ResourcePackDir string
	Config          *config.PlanetsConfig
	EarthDEM        dem.Sampler
}

type packRef struct {
	PackID  string `json:"pack_id"`
	Version [3]int `json:"version"`
}

type moonDimension struct{}

func (moonDimension) Range() cube.Range                 { return cube.Range{-64, 319} }
func (moonDimension) WaterEvaporates() bool             { return false }
func (moonDimension) LavaSpreadDuration() time.Duration { return time.Second }
func (moonDimension) WeatherCycle() bool                { return false }
func (moonDimension) TimeCycle() bool                   { return true }

var (
	registerMoonOnce sync.Once
	moonDimInstance  = moonDimension{}
)

func ensureMoonDimensionRegistered() error {
	var regErr error
	registerMoonOnce.Do(func() {
		if _, ok := world.DimensionByID(int(MoonDimID)); ok {
			return
		}
		regErr = world.RegisterDimension(int(MoonDimID), "world:moon", moonDimInstance)
	})
	return regErr
}

// ElevationToBlockY maps real meters above/below sea level to Minecraft Y coordinates.
func ElevationToBlockY(meters float64) int16 {
	if meters < 0 {
		depth := math.Min(30.0, math.Abs(meters)/100.0)
		return SeaLevel - int16(math.Max(1.0, math.Round(depth)))
	}
	if meters < 20 {
		return SeaLevel + int16(math.Round(meters/10.0))
	}
	// Smooth vertical exaggeration so Mt. Fuji (3776m) rises dramatically to y ~ 236.
	scaled := 2.0 + math.Pow(meters/3800.0, 0.85)*172.0
	y := min(max(int(math.Round(float64(SeaLevel)+scaled)), int(SeaLevel)), 300)
	return int16(y)
}

// MoonSurfaceY computes deterministic multi-scale cratered lunar surface height at (x, z).
func MoonSurfaceY(x, z int) int16 {
	fx, fz := float64(x), float64(z)
	// Gentle maria undulations.
	h := 72.0 + 3.5*math.Sin(fx*0.035)*math.Cos(fz*0.035) + 1.8*math.Sin(fx*0.09+fz*0.07)

	type crater struct {
		cx, cz, r, depth float64
	}
	craters := []crater{
		{cx: 0, cz: 0, r: 22, depth: 5},
		{cx: -55, cz: -40, r: 34, depth: 10},
		{cx: 60, cz: 35, r: 28, depth: 9},
		{cx: -40, cz: 65, r: 24, depth: 7},
		{cx: 50, cz: -60, r: 19, depth: 6},
		{cx: -85, cz: 15, r: 16, depth: 5},
		{cx: 15, cz: -85, r: 20, depth: 6},
		{cx: 85, cz: -15, r: 14, depth: 5},
		{cx: -15, cz: 32, r: 11, depth: 4},
		{cx: 28, cz: 78, r: 13, depth: 4},
	}

	for _, c := range craters {
		d := math.Hypot(fx-c.cx, fz-c.cz)
		if d < c.r {
			t := d / c.r
			// Bowl interior.
			h -= c.depth * (1.0 - t*t)
		} else if d < c.r*1.28 {
			// Raised ejecta rim.
			t := (d - c.r) / (c.r * 0.28)
			h += (c.depth * 0.28) * math.Sin(t*math.Pi)
		}
	}

	val := min(max(int(math.Round(h)), 40), 140)
	return int16(val)
}

// Generate creates the M3 Japan + Moon Bedrock world, writes custom dimension metadata, and packs .mcworld.
func Generate(opts Options) error {
	if opts.WorldDir == "" {
		return errors.New("world directory is required")
	}
	if opts.Config == nil {
		return errors.New("planets config is required")
	}
	if opts.EarthDEM == nil {
		return errors.New("earth DEM sampler is required")
	}
	if opts.WorldName == "" {
		opts.WorldName = "World Planets: Japan & Moon (M3)"
	}

	earth, err := opts.Config.PlanetByID("earth")
	if err != nil {
		return err
	}
	moon, err := opts.Config.PlanetByID("moon")
	if err != nil {
		return err
	}
	if err := ensureMoonDimensionRegistered(); err != nil {
		return fmt.Errorf("register moon dimension: %w", err)
	}

	if err := os.RemoveAll(opts.WorldDir); err != nil {
		return fmt.Errorf("clean world dir: %w", err)
	}
	if err := os.MkdirAll(opts.WorldDir, 0o750); err != nil {
		return fmt.Errorf("create world dir: %w", err)
	}

	if err := writeWorldsToMCDB(opts, earth, moon); err != nil {
		return err
	}

	if err := writeCustomDimensionTables(filepath.Join(opts.WorldDir, "db"), opts.Config); err != nil {
		return err
	}

	if opts.BehaviorPackDir != "" {
		if err := copyDir(opts.BehaviorPackDir, filepath.Join(opts.WorldDir, "behavior_packs", "world_bp")); err != nil {
			return fmt.Errorf("embed behavior pack: %w", err)
		}
	}
	if opts.ResourcePackDir != "" {
		if err := copyDir(opts.ResourcePackDir, filepath.Join(opts.WorldDir, "resource_packs", "world_rp")); err != nil {
			return fmt.Errorf("embed resource pack: %w", err)
		}
	}
	if err := writePackRefs(opts.WorldDir); err != nil {
		return err
	}

	if opts.OutputZip != "" {
		if err := packMCWorld(opts.WorldDir, opts.OutputZip); err != nil {
			return err
		}
	}
	return nil
}

type blockPalette struct {
	bedrock     uint32
	stone       uint32
	andesite    uint32
	cobblestone uint32
	gravel      uint32
	dirt        uint32
	grass       uint32
	sand        uint32
	snow        uint32
	water       uint32
	stoneBricks uint32
	redConc     uint32
	whiteConc   uint32
	glass       uint32
	seaLantern  uint32
}

type biomePalette struct {
	ocean       uint32
	beach       uint32
	plains      uint32
	forest      uint32
	taiga       uint32
	stonyPeaks  uint32
	snowySlopes uint32
}

func newBlockPalette() blockPalette {
	return blockPalette{
		bedrock:     world.BlockRuntimeID(block.Bedrock{}),
		stone:       world.BlockRuntimeID(block.Stone{}),
		andesite:    world.BlockRuntimeID(block.Andesite{}),
		cobblestone: world.BlockRuntimeID(block.Cobblestone{}),
		gravel:      world.BlockRuntimeID(block.Gravel{}),
		dirt:        world.BlockRuntimeID(block.Dirt{}),
		grass:       world.BlockRuntimeID(block.Grass{}),
		sand:        world.BlockRuntimeID(block.Sand{}),
		snow:        world.BlockRuntimeID(block.Snow{}),
		water:       world.BlockRuntimeID(block.Water{Still: true, Depth: 8}),
		stoneBricks: world.BlockRuntimeID(block.StoneBricks{}),
		redConc:     world.BlockRuntimeID(block.Concrete{Colour: item.ColourRed()}),
		whiteConc:   world.BlockRuntimeID(block.Concrete{Colour: item.ColourWhite()}),
		glass:       world.BlockRuntimeID(block.Glass{}),
		seaLantern:  world.BlockRuntimeID(block.SeaLantern{}),
	}
}

func newBiomePalette() (biomePalette, error) {
	var bp biomePalette
	var err error
	if bp.ocean, err = toBiomeID(biome.Ocean{}.EncodeBiome()); err != nil {
		return bp, err
	}
	if bp.beach, err = toBiomeID(biome.Beach{}.EncodeBiome()); err != nil {
		return bp, err
	}
	if bp.plains, err = toBiomeID(biome.Plains{}.EncodeBiome()); err != nil {
		return bp, err
	}
	if bp.forest, err = toBiomeID(biome.Forest{}.EncodeBiome()); err != nil {
		return bp, err
	}
	if bp.taiga, err = toBiomeID(biome.Taiga{}.EncodeBiome()); err != nil {
		return bp, err
	}
	if bp.stonyPeaks, err = toBiomeID(biome.StonyPeaks{}.EncodeBiome()); err != nil {
		return bp, err
	}
	if bp.snowySlopes, err = toBiomeID(biome.SnowySlopes{}.EncodeBiome()); err != nil {
		return bp, err
	}
	return bp, nil
}

func writeWorldsToMCDB(opts Options, earth, moon *config.PlanetDefinition) (retErr error) {
	db, err := mcdb.Config{
		Log: slog.New(slog.DiscardHandler),
	}.Open(opts.WorldDir)
	if err != nil {
		return fmt.Errorf("open mcdb: %w", err)
	}
	defer func() {
		if cerr := db.Close(); cerr != nil && retErr == nil {
			retErr = fmt.Errorf("close mcdb: %w", cerr)
		}
	}()

	blocks := newBlockPalette()
	biomes, err := newBiomePalette()
	if err != nil {
		return err
	}

	txF, tzF := config.GeoToSurface(earth, TokyoTowerLat, TokyoTowerLon)
	towerX := int(math.Round(txF))
	towerZ := int(math.Round(tzF))
	towerGroundY := max(ElevationToBlockY(opts.EarthDEM.ElevationMeters(TokyoTowerLat, TokyoTowerLon)), SeaLevel+1)

	if err := generateEarth(db, opts, earth, blocks, biomes, towerX, towerZ, towerGroundY); err != nil {
		return err
	}

	if err := generateMoon(db, moon, blocks, biomes); err != nil {
		return err
	}

	settings := db.Settings()
	settings.Name = opts.WorldName
	settings.Spawn = cube.Pos{towerX - 10, int(towerGroundY) + 2, towerZ}
	settings.DefaultGameMode = world.GameModeCreative
	settings.Difficulty = world.DifficultyPeaceful
	settings.Time = 6000
	settings.TimeCycle = true
	settings.WeatherCycle = false
	db.SaveSettings(settings)
	return nil
}

func generateEarth(
	db *mcdb.DB,
	opts Options,
	earth *config.PlanetDefinition,
	blocks blockPalette,
	biomes biomePalette,
	towerX, towerZ int,
	towerGroundY int16,
) error {
	minCX := int(math.Floor(earth.Bounds.MinX / 16.0))
	maxCX := int(math.Ceil(earth.Bounds.MaxX/16.0)) - 1
	minCZ := int(math.Floor(earth.Bounds.MinZ / 16.0))
	maxCZ := int(math.Ceil(earth.Bounds.MaxZ/16.0)) - 1

	dimRange := world.Overworld.Range()
	minY, err := toInt16(dimRange.Min())
	if err != nil {
		return err
	}
	maxY, err := toInt16(dimRange.Max())
	if err != nil {
		return err
	}

	width := (maxCX - minCX + 1) * 16
	height := (maxCZ - minCZ + 1) * 16
	var preview *image.RGBA
	if opts.PreviewPNG != "" {
		preview = image.NewRGBA(image.Rect(0, 0, width, height))
	}

	for cx := minCX; cx <= maxCX; cx++ {
		for cz := minCZ; cz <= maxCZ; cz++ {
			c := chunk.New(world.DefaultBlockRegistry, dimRange)

			for lx := range uint8(16) {
				wx := cx*16 + int(lx)
				for lz := range uint8(16) {
					wz := cz*16 + int(lz)
					lat, lon := config.SurfaceToGeo(earth, float64(wx), float64(wz))
					meters := opts.EarthDEM.ElevationMeters(lat, lon)
					topY := ElevationToBlockY(meters)

					biomeID, topBlock, subBlock, pCol := classifyEarthColumn(meters)

					c.SetBlock(lx, minY, lz, 0, blocks.bedrock)
					for y := minY + 1; y <= topY; y++ {
						var rid uint32
						switch {
						case y == topY:
							rid = topBlock(blocks)
						case y >= topY-3:
							rid = subBlock(blocks)
						default:
							rid = blocks.stone
						}
						c.SetBlock(lx, y, lz, 0, rid)
					}

					for y := topY + 1; y <= SeaLevel; y++ {
						c.SetBlock(lx, y, lz, 0, blocks.water)
					}

					for y := minY; y <= maxY; y += 4 {
						c.SetBiome(lx, y, lz, biomeID(biomes))
					}

					if preview != nil {
						px := wx - minCX*16
						py := wz - minCZ*16
						preview.SetRGBA(px, py, pCol)
					}
				}
			}

			stampTokyoTowerInChunk(c, cx, cz, towerX, towerZ, towerGroundY, blocks)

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
			if err := db.StoreColumn(pos, world.Overworld, &chunk.Column{Chunk: c}); err != nil {
				return fmt.Errorf("store earth chunk (%d, %d): %w", cx, cz, err)
			}
		}
	}

	if preview != nil {
		// Mark Tokyo Tower with a crisp red crosshair on the preview PNG.
		px := towerX - minCX*16
		py := towerZ - minCZ*16
		red := color.RGBA{R: 255, G: 30, B: 30, A: 255}
		for d := -4; d <= 4; d++ {
			preview.SetRGBA(px+d, py, red)
			preview.SetRGBA(px, py+d, red)
		}
		if err := writePNG(opts.PreviewPNG, preview); err != nil {
			return err
		}
	}
	return nil
}

func classifyEarthColumn(meters float64) (
	biomeFn func(biomePalette) uint32,
	topFn func(blockPalette) uint32,
	subFn func(blockPalette) uint32,
	previewCol color.RGBA,
) {
	switch {
	case meters < 0:
		shade := uint8(math.Max(28, 125+meters/35.0))
		return func(b biomePalette) uint32 { return b.ocean },
			func(p blockPalette) uint32 { return p.sand },
			func(p blockPalette) uint32 { return p.gravel },
			color.RGBA{R: 16, G: shade / 2, B: shade + 40, A: 255}
	case meters < 4:
		return func(b biomePalette) uint32 { return b.beach },
			func(p blockPalette) uint32 { return p.sand },
			func(p blockPalette) uint32 { return p.sand },
			color.RGBA{R: 215, G: 198, B: 140, A: 255}
	case meters < 350:
		return func(b biomePalette) uint32 { return b.plains },
			func(p blockPalette) uint32 { return p.grass },
			func(p blockPalette) uint32 { return p.dirt },
			color.RGBA{R: 88, G: 158, B: 74, A: 255}
	case meters < 1200:
		return func(b biomePalette) uint32 { return b.forest },
			func(p blockPalette) uint32 { return p.grass },
			func(p blockPalette) uint32 { return p.dirt },
			color.RGBA{R: 52, G: 118, B: 56, A: 255}
	case meters < 1800:
		return func(b biomePalette) uint32 { return b.taiga },
			func(p blockPalette) uint32 { return p.grass },
			func(p blockPalette) uint32 { return p.stone },
			color.RGBA{R: 46, G: 94, B: 68, A: 255}
	case meters < 2500:
		return func(b biomePalette) uint32 { return b.stonyPeaks },
			func(p blockPalette) uint32 { return p.andesite },
			func(p blockPalette) uint32 { return p.stone },
			color.RGBA{R: 128, G: 124, B: 120, A: 255}
	default:
		return func(b biomePalette) uint32 { return b.snowySlopes },
			func(p blockPalette) uint32 { return p.snow },
			func(p blockPalette) uint32 { return p.stone },
			color.RGBA{R: 242, G: 246, B: 252, A: 255}
	}
}

func stampTokyoTowerInChunk(
	c *chunk.Chunk,
	cx, cz, towerX, towerZ int,
	groundY int16,
	blocks blockPalette,
) {
	const plazaRadius = 12
	chunkMinX := cx * 16
	chunkMinZ := cz * 16
	if towerX+plazaRadius < chunkMinX || towerX-plazaRadius > chunkMinX+15 ||
		towerZ+plazaRadius < chunkMinZ || towerZ-plazaRadius > chunkMinZ+15 {
		return
	}

	setWorldBlock := func(wx int, wy int16, wz int, rid uint32) {
		lx := wx - chunkMinX
		lz := wz - chunkMinZ
		if lx < 0 || lx > 15 || lz < 0 || lz > 15 {
			return
		}
		if wy < -64 || wy > 319 {
			return
		}
		c.SetBlock(uint8(lx), wy, uint8(lz), 0, rid)
	}

	// Stone-brick plaza base.
	for dx := -plazaRadius; dx <= plazaRadius; dx++ {
		for dz := -plazaRadius; dz <= plazaRadius; dz++ {
			for y := groundY - 3; y <= groundY; y++ {
				setWorldBlock(towerX+dx, y, towerZ+dz, blocks.stoneBricks)
			}
		}
	}

	// 45-block Tokyo Tower: tapering red/white lattice legs, main deck at +18, top deck at +32, spire to +45.
	const towerHeight = 45
	for dy := 1; dy <= towerHeight; dy++ {
		y := groundY + int16(dy)
		colorBlock := blocks.redConc
		if (dy/5)%2 == 1 {
			colorBlock = blocks.whiteConc
		}

		switch {
		case dy <= 16:
			// Four tapering corner legs + cross braces every 4 blocks.
			span := 6 - dy/4
			for _, sx := range []int{-span, span} {
				for _, sz := range []int{-span, span} {
					setWorldBlock(towerX+sx, y, towerZ+sz, colorBlock)
				}
			}
			if dy%4 == 0 {
				for s := -span; s <= span; s++ {
					setWorldBlock(towerX+s, y, towerZ-span, colorBlock)
					setWorldBlock(towerX+s, y, towerZ+span, colorBlock)
					setWorldBlock(towerX-span, y, towerZ+s, colorBlock)
					setWorldBlock(towerX+span, y, towerZ+s, colorBlock)
				}
			}
		case dy <= 20:
			// Main observation deck (glass perimeter + concrete floor/roof).
			const r = 3
			for dx := -r; dx <= r; dx++ {
				for dz := -r; dz <= r; dz++ {
					edge := dx == -r || dx == r || dz == -r || dz == r
					switch {
					case dy == 17 || dy == 20:
						setWorldBlock(towerX+dx, y, towerZ+dz, blocks.whiteConc)
					case edge:
						setWorldBlock(towerX+dx, y, towerZ+dz, blocks.glass)
					}
				}
			}
		case dy <= 31:
			// Upper tapering shaft.
			span := 2 - (dy-21)/6
			for _, sx := range []int{-span, span} {
				for _, sz := range []int{-span, span} {
					setWorldBlock(towerX+sx, y, towerZ+sz, colorBlock)
				}
			}
		case dy <= 34:
			// Top observation deck.
			for dx := -2; dx <= 2; dx++ {
				for dz := -2; dz <= 2; dz++ {
					edge := dx == -2 || dx == 2 || dz == -2 || dz == 2
					if dy == 32 || dy == 34 {
						setWorldBlock(towerX+dx, y, towerZ+dz, blocks.redConc)
					} else if edge {
						setWorldBlock(towerX+dx, y, towerZ+dz, blocks.glass)
					}
				}
			}
		case dy < towerHeight:
			// Antenna spire.
			setWorldBlock(towerX, y, towerZ, colorBlock)
		default:
			// Glowing beacon tip.
			setWorldBlock(towerX, y, towerZ, blocks.seaLantern)
		}
	}
}

func generateMoon(
	db *mcdb.DB,
	moon *config.PlanetDefinition,
	blocks blockPalette,
	biomes biomePalette,
) error {
	minCX := int(math.Floor(moon.Bounds.MinX / 16.0))
	maxCX := int(math.Ceil(moon.Bounds.MaxX/16.0)) - 1
	minCZ := int(math.Floor(moon.Bounds.MinZ / 16.0))
	maxCZ := int(math.Ceil(moon.Bounds.MaxZ/16.0)) - 1

	dimRange := moonDimInstance.Range()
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
					topY := MoonSurfaceY(wx, wz)

					c.SetBlock(lx, minY, lz, 0, blocks.bedrock)
					for y := minY + 1; y <= topY; y++ {
						var rid uint32
						switch {
						case y == topY:
							if (wx*31+wz*17)&7 == 0 {
								rid = blocks.gravel
							} else if (wx+wz)%3 == 0 {
								rid = blocks.andesite
							} else {
								rid = blocks.cobblestone
							}
						case y >= topY-3:
							rid = blocks.andesite
						default:
							rid = blocks.stone
						}
						c.SetBlock(lx, y, lz, 0, rid)
					}

					for y := minY; y <= maxY; y += 4 {
						c.SetBiome(lx, y, lz, biomes.stonyPeaks)
					}
				}
			}

			// Small lunar landing beacon at (0, y, 0).
			if cx == 0 && cz == 0 {
				centerY := MoonSurfaceY(0, 0)
				for dx := range uint8(3) {
					for dz := range uint8(3) {
						c.SetBlock(dx, centerY, dz, 0, blocks.stoneBricks)
					}
				}
				c.SetBlock(1, centerY+1, 1, 0, blocks.whiteConc)
				c.SetBlock(1, centerY+2, 1, 0, blocks.seaLantern)
			}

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
			if err := db.StoreColumn(pos, moonDimInstance, &chunk.Column{Chunk: c}); err != nil {
				return fmt.Errorf("store moon chunk (%d, %d): %w", cx, cz, err)
			}
		}
	}
	return nil
}

func writeCustomDimensionTables(dbDir string, cfg *config.PlanetsConfig) (retErr error) {
	ldb, err := leveldb.OpenFile(dbDir, nil)
	if err != nil {
		return fmt.Errorf("open leveldb for custom dimensions: %w", err)
	}
	defer func() {
		if cerr := ldb.Close(); cerr != nil && retErr == nil {
			retErr = fmt.Errorf("close leveldb: %w", cerr)
		}
	}()

	entries := map[string]any{
		"world:moon":          MoonDimID,
		cfg.Orbit.DimensionID: OrbitDimID,
	}
	tableBytes, err := nbt.MarshalEncoding(map[string]any{"entries": entries}, nbt.LittleEndian)
	if err != nil {
		return fmt.Errorf("marshal DimensionNameIdTable: %w", err)
	}
	if err := ldb.Put([]byte("DimensionNameIdTable"), tableBytes, nil); err != nil {
		return fmt.Errorf("put DimensionNameIdTable: %w", err)
	}

	emptyDimNBT, err := nbt.MarshalEncoding(
		map[string]any{"data": map[string]any{"LimboEntities": []any{}}},
		nbt.LittleEndian,
	)
	if err != nil {
		return fmt.Errorf("marshal empty dimension NBT: %w", err)
	}
	for dimName := range entries {
		if err := ldb.Put([]byte(dimName), emptyDimNBT, nil); err != nil {
			return fmt.Errorf("put dimension entry %s: %w", dimName, err)
		}
	}
	return nil
}

func writePNG(target string, img image.Image) (retErr error) {
	if err := os.MkdirAll(filepath.Dir(target), 0o750); err != nil {
		return fmt.Errorf("create preview dir: %w", err)
	}
	//nolint:gosec // Output path is an explicit CLI/caller argument.
	f, err := os.Create(target)
	if err != nil {
		return fmt.Errorf("create preview png: %w", err)
	}
	defer func() {
		if cerr := f.Close(); cerr != nil && retErr == nil {
			retErr = fmt.Errorf("close preview png: %w", cerr)
		}
	}()
	if err := png.Encode(f, img); err != nil {
		return fmt.Errorf("encode preview png: %w", err)
	}
	return nil
}

func toInt16(v int) (int16, error) {
	if v < math.MinInt16 || v > math.MaxInt16 {
		return 0, fmt.Errorf("value out of int16 range: %d", v)
	}
	return int16(v), nil
}

func toInt32(v int) (int32, error) {
	if v < math.MinInt32 || v > math.MaxInt32 {
		return 0, fmt.Errorf("value out of int32 range: %d", v)
	}
	return int32(v), nil
}

func toBiomeID(id int) (uint32, error) {
	if id < 0 || id > math.MaxUint32 {
		return 0, fmt.Errorf("biome ID out of uint32 range: %d", id)
	}
	return uint32(id), nil
}

func writePackRefs(worldDir string) error {
	bpRefs := []packRef{{PackID: BehaviorPackUUID, Version: [3]int{0, 1, 0}}}
	rpRefs := []packRef{{PackID: ResourcePackUUID, Version: [3]int{0, 1, 0}}}

	if err := writeJSONFile(filepath.Join(worldDir, "world_behavior_packs.json"), bpRefs); err != nil {
		return err
	}
	return writeJSONFile(filepath.Join(worldDir, "world_resource_packs.json"), rpRefs)
}

func writeJSONFile(target string, value any) error {
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal %s: %w", target, err)
	}
	data = append(data, '\n')
	if err := os.WriteFile(target, data, 0o600); err != nil {
		return fmt.Errorf("write %s: %w", target, err)
	}
	return nil
}

func copyDir(srcDir, dstDir string) error {
	return filepath.WalkDir(srcDir, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		rel, err := filepath.Rel(srcDir, path)
		if err != nil {
			return fmt.Errorf("rel path %s: %w", path, err)
		}
		target := filepath.Join(dstDir, rel)
		if d.IsDir() {
			return os.MkdirAll(target, 0o750)
		}
		//nolint:gosec // Source files are walked from caller-provided pack directory.
		src, err := os.Open(path)
		if err != nil {
			return fmt.Errorf("open %s: %w", path, err)
		}
		//nolint:gosec // Target path is constructed under dstDir from WalkDir relative path.
		dst, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
		if err != nil {
			_ = src.Close()
			return fmt.Errorf("create %s: %w", target, err)
		}
		_, copyErr := io.Copy(dst, src)
		closeDstErr := dst.Close()
		closeSrcErr := src.Close()
		if copyErr != nil {
			return fmt.Errorf("copy %s: %w", rel, copyErr)
		}
		if closeDstErr != nil {
			return fmt.Errorf("close %s: %w", target, closeDstErr)
		}
		if closeSrcErr != nil {
			return fmt.Errorf("close %s: %w", path, closeSrcErr)
		}
		return nil
	})
}

func packMCWorld(worldDir, outZip string) (retErr error) {
	if err := os.MkdirAll(filepath.Dir(outZip), 0o750); err != nil {
		return fmt.Errorf("create output dir: %w", err)
	}
	//nolint:gosec // Output path is an explicit CLI/caller argument.
	f, err := os.Create(outZip)
	if err != nil {
		return fmt.Errorf("create mcworld archive: %w", err)
	}
	defer func() {
		if cerr := f.Close(); cerr != nil && retErr == nil {
			retErr = fmt.Errorf("close mcworld file: %w", cerr)
		}
	}()

	zw := zip.NewWriter(f)
	defer func() {
		if cerr := zw.Close(); cerr != nil && retErr == nil {
			retErr = fmt.Errorf("close mcworld zip writer: %w", cerr)
		}
	}()

	return filepath.WalkDir(worldDir, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() {
			return nil
		}
		if base := filepath.Base(path); base == "LOCK" || base == "CURRENT.bak" {
			return nil
		}
		rel, err := filepath.Rel(worldDir, path)
		if err != nil {
			return fmt.Errorf("rel path %s: %w", path, err)
		}
		headerName := filepath.ToSlash(rel)
		w, err := zw.Create(headerName)
		if err != nil {
			return fmt.Errorf("create zip entry %s: %w", headerName, err)
		}
		//nolint:gosec // Path comes strictly from walking opts.WorldDir.
		src, err := os.Open(path)
		if err != nil {
			return fmt.Errorf("open %s: %w", path, err)
		}
		_, copyErr := io.Copy(w, src)
		closeErr := src.Close()
		if copyErr != nil {
			return fmt.Errorf("copy %s: %w", headerName, copyErr)
		}
		if closeErr != nil {
			return fmt.Errorf("close %s: %w", path, closeErr)
		}
		return nil
	})
}
