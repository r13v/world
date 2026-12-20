// Package polygon generates multi-planet Bedrock LevelDB worlds (Earth + landmarks + Moon + Mars + Venus + Jupiter + custom ores).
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
	"maps"
	"math"
	"os"
	"path/filepath"
	"runtime"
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

	// BehaviorPackUUID matches addon/packs/BP/manifest.json.
	BehaviorPackUUID = "98991973-fb17-450f-a372-a70e0cf752f3"
	// ResourcePackUUID matches addon/packs/RP/manifest.json.
	ResourcePackUUID = "f4df435d-65bf-4b2d-af54-9a53303e8ed9"
)

// Options configures world generation.
type Options struct {
	WorldName       string
	WorldDir        string
	OutputZip       string
	PreviewPNG      string
	EarthTexturePNG string
	BehaviorPackDir string
	ResourcePackDir string
	Config          *config.PlanetsConfig
	Landmarks       []config.LandmarkDefinition
	EarthDEM        dem.Sampler
}

type packRef struct {
	PackID  string `json:"pack_id"`
	Version [3]int `json:"version"`
}

type customDimension struct {
	id              int32
	waterEvaporates bool
	weatherCycle    bool
}

func (customDimension) Range() cube.Range                 { return cube.Range{-64, 319} }
func (d customDimension) WaterEvaporates() bool           { return d.waterEvaporates }
func (customDimension) LavaSpreadDuration() time.Duration { return time.Second }
func (d customDimension) WeatherCycle() bool              { return d.weatherCycle }
func (customDimension) TimeCycle() bool                   { return true }

var customDimsMu sync.Mutex

func registerPlanetDimension(p *config.PlanetDefinition, waterEvaporates, weatherCycle bool) (world.Dimension, error) {
	if p.DimensionNumericID < 1000 {
		return nil, fmt.Errorf("planet %q dimension %q requires dimensionNumericId >= 1000", p.ID, p.DimensionID)
	}
	customDimsMu.Lock()
	defer customDimsMu.Unlock()

	if existing, ok := world.DimensionByID(int(p.DimensionNumericID)); ok {
		return existing, nil
	}
	dim := customDimension{
		id:              p.DimensionNumericID,
		waterEvaporates: waterEvaporates,
		weatherCycle:    weatherCycle,
	}
	if err := world.RegisterDimension(int(p.DimensionNumericID), p.DimensionID, dim); err != nil {
		return nil, fmt.Errorf("register dimension %s (%d): %w", p.DimensionID, p.DimensionNumericID, err)
	}
	return dim, nil
}

// ElevationToBlockY maps real meters above/below sea level to playable Minecraft Y coordinates.
// Plains stay gently flat (0..400m -> +1..8), plateaus roll softly (400..1500m -> +8..26),
// and major mountain ranges rise cleanly to ~y=213 without artificial low-elevation spikes.
func ElevationToBlockY(meters float64) int16 {
	if meters <= 0 {
		depth := math.Min(28.0, math.Abs(meters)/180.0)
		return SeaLevel - int16(math.Max(1.0, math.Round(depth)))
	}
	var dy float64
	switch {
	case meters <= 400:
		dy = 1.0 + (meters/400.0)*7.0
	case meters <= 1500:
		dy = 8.0 + ((meters-400.0)/1100.0)*18.0
	default:
		dy = 26.0 + math.Pow((meters-1500.0)/7350.0, 1.05)*125.0
	}
	y := min(max(int(math.Round(float64(SeaLevel)+dy)), int(SeaLevel)+1), 240)
	return int16(y)
}

// MoonSurfaceY computes deterministic multi-scale cratered lunar surface height at (x, z).
func MoonSurfaceY(x, z int) int16 {
	fx, fz := float64(x), float64(z)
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
			h -= c.depth * (1.0 - t*t)
		} else if d < c.r*1.28 {
			t := (d - c.r) / (c.r * 0.28)
			h += (c.depth * 0.28) * math.Sin(t*math.Pi)
		}
	}

	val := min(max(int(math.Round(h)), 40), 140)
	return int16(val)
}

// Generate creates the multi-planet Bedrock world (Earth, Moon, Mars, Venus, Jupiter + custom ores) and packs .mcworld.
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
		opts.WorldName = "World Planets: Solar System"
	}

	earth, err := opts.Config.PlanetByID("earth")
	if err != nil {
		return err
	}
	moon, err := opts.Config.PlanetByID("moon")
	if err != nil {
		return err
	}
	mars, _ := opts.Config.PlanetByID("mars")
	venus, _ := opts.Config.PlanetByID("venus")
	jupiter, _ := opts.Config.PlanetByID("jupiter")
	saturn, _ := opts.Config.PlanetByID("saturn")
	europa, _ := opts.Config.PlanetByID("europa")

	ensureCustomBlocksRegistered()
	moonDim, err := registerPlanetDimension(moon, false, false)
	if err != nil {
		return err
	}
	var marsDim, venusDim, jupiterDim, saturnDim, europaDim world.Dimension
	if mars != nil {
		marsDim, err = registerPlanetDimension(mars, true, false)
		if err != nil {
			return err
		}
	}
	if venus != nil {
		venusDim, err = registerPlanetDimension(venus, true, false)
		if err != nil {
			return err
		}
	}
	if jupiter != nil {
		jupiterDim, err = registerPlanetDimension(jupiter, false, true)
		if err != nil {
			return err
		}
	}
	if saturn != nil {
		saturnDim, err = registerPlanetDimension(saturn, false, false)
		if err != nil {
			return err
		}
	}
	if europa != nil {
		europaDim, err = registerPlanetDimension(europa, false, false)
		if err != nil {
			return err
		}
	}

	if err := os.RemoveAll(opts.WorldDir); err != nil {
		return fmt.Errorf("clean world dir: %w", err)
	}
	if err := os.MkdirAll(opts.WorldDir, 0o750); err != nil {
		return fmt.Errorf("create world dir: %w", err)
	}

	dims := planetDims{
		moon:    moonDim,
		mars:    marsDim,
		venus:   venusDim,
		jupiter: jupiterDim,
		saturn:  saturnDim,
		europa:  europaDim,
	}
	if err := writeWorldsToMCDB(opts, earth, moon, mars, venus, jupiter, saturn, europa, dims); err != nil {
		return err
	}

	if err := writeCustomDimensionTables(filepath.Join(opts.WorldDir, "db"), opts.Config); err != nil {
		return err
	}

	if opts.EarthTexturePNG != "" {
		if err := patchEarthAtlasInDB(filepath.Join(opts.WorldDir, "db"), opts.EarthTexturePNG, opts.Landmarks); err != nil {
			return err
		}
	}

	if opts.BehaviorPackDir != "" {
		if err := copyDir(opts.BehaviorPackDir, filepath.Join(opts.WorldDir, "behavior_packs", "world_bp")); err != nil {
			return fmt.Errorf("embed behavior pack: %w", err)
		}
	}
	if opts.ResourcePackDir != "" {
		rpDst := filepath.Join(opts.WorldDir, "resource_packs", "world_rp")
		if err := copyDir(opts.ResourcePackDir, rpDst); err != nil {
			return fmt.Errorf("embed resource pack: %w", err)
		}
		if opts.EarthTexturePNG != "" {
			texBytes, err := os.ReadFile(opts.EarthTexturePNG)
			if err != nil {
				return fmt.Errorf("read exported earth texture: %w", err)
			}
			embeddedTex := filepath.Join(rpDst, "textures", "entity", "planet_earth.png")
			//nolint:gosec // embeddedTex is a fixed path inside opts.WorldDir/resource_packs/world_rp.
			if err := os.WriteFile(embeddedTex, texBytes, 0o600); err != nil {
				return fmt.Errorf("update embedded earth texture: %w", err)
			}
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
	air              uint32
	bedrock          uint32
	stone            uint32
	andesite         uint32
	cobblestone      uint32
	gravel           uint32
	dirt             uint32
	grass            uint32
	sand             uint32
	redSand          uint32
	sandstone        uint32
	redSandstone     uint32
	orangeTerra      uint32
	redTerra         uint32
	yellowTerra      uint32
	basalt           uint32
	blackstone       uint32
	lava             uint32
	snow             uint32
	packedIce        uint32
	blueIce          uint32
	quartz           uint32
	water            uint32
	stoneBricks      uint32
	bricks           uint32
	gold             uint32
	redConc          uint32
	whiteConc        uint32
	grayConc         uint32
	cyanConc         uint32
	blueConc         uint32
	glass            uint32
	seaLantern       uint32
	oakLog           uint32
	oakLeaves        uint32
	oakPlanks        uint32
	spruceLog        uint32
	spruceLeaves     uint32
	birchLog         uint32
	birchLeaves      uint32
	jungleLog        uint32
	jungleLeaves     uint32
	acaciaLog        uint32
	acaciaLeaves     uint32
	shortGrass       uint32
	poppy            uint32
	dandelion        uint32
	cactus           uint32
	dirtPath         uint32
	farmland         uint32
	wheat            uint32
	oakFence         uint32
	torch            uint32
	lunarTitaniumOre uint32
	marsCrimsonOre   uint32
	venusSulfurOre   uint32
}

type biomePalette struct {
	ocean           uint32
	deepOcean       uint32
	frozenOcean     uint32
	beach           uint32
	plains          uint32
	sunflowerPlains uint32
	forest          uint32
	birchForest     uint32
	taiga           uint32
	snowyTaiga      uint32
	desert          uint32
	jungle          uint32
	bambooJungle    uint32
	savanna         uint32
	badlands        uint32
	stonyPeaks      uint32
	snowyPlains     uint32
	snowySlopes     uint32
}

func newBlockPalette() blockPalette {
	wheatRID := world.BlockRuntimeID(block.WheatSeeds{})
	if ripeWheat, ok := world.BlockByName("minecraft:wheat", map[string]any{"growth": int32(7)}); ok {
		wheatRID = world.BlockRuntimeID(ripeWheat)
	}
	return blockPalette{
		air:              world.BlockRuntimeID(block.Air{}),
		bedrock:          world.BlockRuntimeID(block.Bedrock{}),
		stone:            world.BlockRuntimeID(block.Stone{}),
		andesite:         world.BlockRuntimeID(block.Andesite{}),
		cobblestone:      world.BlockRuntimeID(block.Cobblestone{}),
		gravel:           world.BlockRuntimeID(block.Gravel{}),
		dirt:             world.BlockRuntimeID(block.Dirt{}),
		grass:            world.BlockRuntimeID(block.Grass{}),
		sand:             world.BlockRuntimeID(block.Sand{}),
		redSand:          world.BlockRuntimeID(block.Sand{Red: true}),
		sandstone:        world.BlockRuntimeID(block.Sandstone{}),
		redSandstone:     world.BlockRuntimeID(block.Sandstone{Red: true}),
		orangeTerra:      world.BlockRuntimeID(block.StainedTerracotta{Colour: item.ColourOrange()}),
		redTerra:         world.BlockRuntimeID(block.StainedTerracotta{Colour: item.ColourRed()}),
		yellowTerra:      world.BlockRuntimeID(block.StainedTerracotta{Colour: item.ColourYellow()}),
		basalt:           world.BlockRuntimeID(block.Basalt{}),
		blackstone:       world.BlockRuntimeID(block.Blackstone{}),
		lava:             world.BlockRuntimeID(block.Lava{Still: true, Depth: 8}),
		snow:             world.BlockRuntimeID(block.Snow{}),
		packedIce:        world.BlockRuntimeID(block.PackedIce{}),
		blueIce:          world.BlockRuntimeID(block.BlueIce{}),
		quartz:           world.BlockRuntimeID(block.Quartz{}),
		water:            world.BlockRuntimeID(block.Water{Still: true, Depth: 8}),
		stoneBricks:      world.BlockRuntimeID(block.StoneBricks{}),
		bricks:           world.BlockRuntimeID(block.Bricks{}),
		gold:             world.BlockRuntimeID(block.Gold{}),
		redConc:          world.BlockRuntimeID(block.Concrete{Colour: item.ColourRed()}),
		whiteConc:        world.BlockRuntimeID(block.Concrete{Colour: item.ColourWhite()}),
		grayConc:         world.BlockRuntimeID(block.Concrete{Colour: item.ColourGrey()}),
		cyanConc:         world.BlockRuntimeID(block.Concrete{Colour: item.ColourCyan()}),
		blueConc:         world.BlockRuntimeID(block.Concrete{Colour: item.ColourBlue()}),
		glass:            world.BlockRuntimeID(block.Glass{}),
		seaLantern:       world.BlockRuntimeID(block.SeaLantern{}),
		oakLog:           world.BlockRuntimeID(block.Log{Wood: block.OakWood()}),
		oakLeaves:        world.BlockRuntimeID(block.Leaves{Type: block.OakLeaves(), Persistent: true}),
		oakPlanks:        world.BlockRuntimeID(block.Planks{Wood: block.OakWood()}),
		spruceLog:        world.BlockRuntimeID(block.Log{Wood: block.SpruceWood()}),
		spruceLeaves:     world.BlockRuntimeID(block.Leaves{Type: block.SpruceLeaves(), Persistent: true}),
		birchLog:         world.BlockRuntimeID(block.Log{Wood: block.BirchWood()}),
		birchLeaves:      world.BlockRuntimeID(block.Leaves{Type: block.BirchLeaves(), Persistent: true}),
		jungleLog:        world.BlockRuntimeID(block.Log{Wood: block.JungleWood()}),
		jungleLeaves:     world.BlockRuntimeID(block.Leaves{Type: block.JungleLeaves(), Persistent: true}),
		acaciaLog:        world.BlockRuntimeID(block.Log{Wood: block.AcaciaWood()}),
		acaciaLeaves:     world.BlockRuntimeID(block.Leaves{Type: block.AcaciaLeaves(), Persistent: true}),
		shortGrass:       world.BlockRuntimeID(block.ShortGrass{}),
		poppy:            world.BlockRuntimeID(block.Flower{Type: block.Poppy()}),
		dandelion:        world.BlockRuntimeID(block.Flower{Type: block.Dandelion()}),
		cactus:           world.BlockRuntimeID(block.Cactus{}),
		dirtPath:         world.BlockRuntimeID(block.DirtPath{}),
		farmland:         world.BlockRuntimeID(block.Farmland{Hydration: 7}),
		wheat:            wheatRID,
		oakFence:         world.BlockRuntimeID(block.WoodFence{Wood: block.OakWood()}),
		torch:            world.BlockRuntimeID(block.Torch{}),
		lunarTitaniumOre: world.BlockRuntimeID(lunarTitaniumBlock),
		marsCrimsonOre:   world.BlockRuntimeID(marsCrimsonBlock),
		venusSulfurOre:   world.BlockRuntimeID(venusSulfurBlock),
	}
}

func newBiomePalette() (biomePalette, error) {
	var bp biomePalette
	pairs := []struct {
		dst *uint32
		raw int
	}{
		{&bp.ocean, biome.Ocean{}.EncodeBiome()},
		{&bp.deepOcean, biome.DeepOcean{}.EncodeBiome()},
		{&bp.frozenOcean, biome.FrozenOcean{}.EncodeBiome()},
		{&bp.beach, biome.Beach{}.EncodeBiome()},
		{&bp.plains, biome.Plains{}.EncodeBiome()},
		{&bp.sunflowerPlains, biome.SunflowerPlains{}.EncodeBiome()},
		{&bp.forest, biome.Forest{}.EncodeBiome()},
		{&bp.birchForest, biome.BirchForest{}.EncodeBiome()},
		{&bp.taiga, biome.Taiga{}.EncodeBiome()},
		{&bp.snowyTaiga, biome.SnowyTaiga{}.EncodeBiome()},
		{&bp.desert, biome.Desert{}.EncodeBiome()},
		{&bp.jungle, biome.Jungle{}.EncodeBiome()},
		{&bp.bambooJungle, biome.BambooJungle{}.EncodeBiome()},
		{&bp.savanna, biome.Savanna{}.EncodeBiome()},
		{&bp.badlands, biome.Badlands{}.EncodeBiome()},
		{&bp.stonyPeaks, biome.StonyPeaks{}.EncodeBiome()},
		{&bp.snowyPlains, biome.SnowyPlains{}.EncodeBiome()},
		{&bp.snowySlopes, biome.SnowySlopes{}.EncodeBiome()},
	}
	for _, p := range pairs {
		id, err := toBiomeID(p.raw)
		if err != nil {
			return bp, err
		}
		*p.dst = id
	}
	return bp, nil
}

func resolveEarthLandmarks(earth *config.PlanetDefinition, sampler dem.Sampler, defs []config.LandmarkDefinition) []placedLandmark {
	placed := make([]placedLandmark, 0, len(defs))
	for _, lm := range defs {
		if lm.PlanetID != "earth" {
			continue
		}
		if lm.Lat < earth.GeoBounds.MinLat || lm.Lat > earth.GeoBounds.MaxLat ||
			lm.Lon < earth.GeoBounds.MinLon || lm.Lon > earth.GeoBounds.MaxLon {
			continue
		}
		xF, zF := config.GeoToSurface(earth, lm.Lat, lm.Lon)
		groundY := max(ElevationToBlockY(sampler.ElevationMeters(lm.Lat, lm.Lon)), SeaLevel+1)
		placed = append(placed, placedLandmark{
			id:         lm.ID,
			kind:       lm.Kind,
			x:          int(math.Round(xF)),
			z:          int(math.Round(zF)),
			groundY:    groundY,
			cityStyle:  lm.CityStyle,
			cityRadius: lm.CityRadius,
		})
	}
	return placed
}

type planetDims struct {
	moon    world.Dimension
	mars    world.Dimension
	venus   world.Dimension
	jupiter world.Dimension
	saturn  world.Dimension
	europa  world.Dimension
}

func writeWorldsToMCDB(opts Options, earth, moon, mars, venus, jupiter, saturn, europa *config.PlanetDefinition, dims planetDims) (retErr error) {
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

	earthLandmarks := resolveEarthLandmarks(earth, opts.EarthDEM, opts.Landmarks)
	if err := generateEarthParallel(db, opts, earth, blocks, biomes, earthLandmarks); err != nil {
		return err
	}

	if err := generateMoon(db, dims.moon, moon, blocks, biomes); err != nil {
		return err
	}

	if mars != nil {
		if err := generateMars(db, dims.mars, mars, blocks, biomes); err != nil {
			return err
		}
	}

	if venus != nil {
		if err := generateVenus(db, dims.venus, venus, blocks, biomes); err != nil {
			return err
		}
	}

	if jupiter != nil {
		if err := generateJupiter(db, dims.jupiter, jupiter, blocks, biomes); err != nil {
			return err
		}
	}

	if saturn != nil {
		if err := generateSaturn(db, dims.saturn, saturn, blocks, biomes); err != nil {
			return err
		}
	}

	if europa != nil {
		if err := generateEuropa(db, dims.europa, europa, blocks, biomes); err != nil {
			return err
		}
	}

	spawn := cube.Pos{0, int(SeaLevel) + 12, 0}
	if len(earthLandmarks) > 0 {
		first := earthLandmarks[0]
		spawn = cube.Pos{first.x - 10, int(first.groundY) + 2, first.z}
	}

	settings := db.Settings()
	settings.Name = opts.WorldName
	settings.Spawn = spawn
	settings.DefaultGameMode = world.GameModeCreative
	settings.Difficulty = world.DifficultyEasy
	settings.Time = 6000
	settings.TimeCycle = true
	settings.WeatherCycle = false
	db.SaveSettings(settings)
	return nil
}

type chunkCoord struct {
	cx, cz int
}

type builtChunk struct {
	cx, cz int
	c      *chunk.Chunk
}

func generateEarthParallel(
	db *mcdb.DB,
	opts Options,
	earth *config.PlanetDefinition,
	blocks blockPalette,
	biomes biomePalette,
	landmarks []placedLandmark,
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
	const maxPreviewW = 2048
	const maxPreviewH = 1024
	previewStepX := max(1, width/maxPreviewW)
	previewStepZ := max(1, height/maxPreviewH)
	previewW := width / previewStepX
	previewH := height / previewStepZ
	var preview *image.RGBA
	if opts.PreviewPNG != "" || opts.EarthTexturePNG != "" {
		preview = image.NewRGBA(image.Rect(0, 0, previewW, previewH))
	}

	cities := filterCities(landmarks)
	workers := min(max(runtime.NumCPU(), 1), 12)
	jobs := make(chan chunkCoord, workers*8)
	go func() {
		for cx := minCX; cx <= maxCX; cx++ {
			for cz := minCZ; cz <= maxCZ; cz++ {
				jobs <- chunkCoord{cx: cx, cz: cz}
			}
		}
		close(jobs)
	}()

	results := make(chan builtChunk, workers*4)

	var wg sync.WaitGroup
	for range workers {
		wg.Go(func() {
			for job := range jobs {
				c := buildEarthChunk(
					job.cx, job.cz, minCX, minCZ, minY, maxY, dimRange,
					earth, opts.EarthDEM, blocks, biomes, landmarks, cities,
					preview, previewStepX, previewStepZ,
				)
				results <- builtChunk{cx: job.cx, cz: job.cz, c: c}
			}
		})
	}
	go func() {
		wg.Wait()
		close(results)
	}()

	var storeErr error
	for res := range results {
		if storeErr != nil {
			continue
		}
		cx32, err := toInt32(res.cx)
		if err != nil {
			storeErr = err
			continue
		}
		cz32, err := toInt32(res.cz)
		if err != nil {
			storeErr = err
			continue
		}
		if err := db.StoreColumn(world.ChunkPos{cx32, cz32}, world.Overworld, &chunk.Column{Chunk: res.c}); err != nil {
			storeErr = fmt.Errorf("store earth chunk (%d, %d): %w", res.cx, res.cz, err)
		}
	}
	if storeErr != nil {
		return storeErr
	}

	if preview != nil && opts.EarthTexturePNG != "" {
		tex := downsampleRGBA(preview, 512, 256)
		if err := writePNG(opts.EarthTexturePNG, tex); err != nil {
			return err
		}
	}

	if preview != nil && opts.PreviewPNG != "" {
		red := color.RGBA{R: 255, G: 36, B: 36, A: 255}
		for _, lm := range landmarks {
			px := (lm.x - minCX*16) / previewStepX
			py := (lm.z - minCZ*16) / previewStepZ
			for d := -5; d <= 5; d++ {
				if px+d >= 0 && px+d < previewW && py >= 0 && py < previewH {
					preview.SetRGBA(px+d, py, red)
				}
				if px >= 0 && px < previewW && py+d >= 0 && py+d < previewH {
					preview.SetRGBA(px, py+d, red)
				}
			}
		}
		if err := writePNG(opts.PreviewPNG, preview); err != nil {
			return err
		}
	}
	return nil
}

func buildEarthChunk(
	cx, cz, minCX, minCZ int,
	minY, maxY int16,
	dimRange cube.Range,
	earth *config.PlanetDefinition,
	sampler dem.Sampler,
	blocks blockPalette,
	biomes biomePalette,
	landmarks []placedLandmark,
	cities []placedLandmark,
	preview *image.RGBA,
	previewStepX, previewStepZ int,
) *chunk.Chunk {
	c := chunk.New(world.DefaultBlockRegistry, dimRange)
	nearCities := chunkCities(cx, cz, cities)
	var topYGrid [16][16]int16
	var biomeGrid [16][16]uint32

	for lx := range uint8(16) {
		wx := cx*16 + int(lx)
		for lz := range uint8(16) {
			wz := cz*16 + int(lz)
			lat, lon := config.SurfaceToGeo(earth, float64(wx), float64(wz))
			meters := sampler.ElevationMeters(lat, lon)
			// Antarctica ice sheet below -66 deg where Mercator tiles clamp at -85 deg.
			if lat < -68 && meters < 0 {
				meters = 180 + (-68-lat)*35
			}
			topY := ElevationToBlockY(meters)
			if len(nearCities) > 0 {
				topY = cityTerraceHeight(wx, wz, topY, nearCities)
			}

			biomeID, topRID, subRID, pCol := classifyGlobalEarthColumn(lat, lon, meters, blocks, biomes)
			if len(nearCities) > 0 && topY > SeaLevel && meters < 0 {
				topRID = blocks.grass
				subRID = blocks.dirt
			}
			topYGrid[lx][lz] = topY
			biomeGrid[lx][lz] = biomeID

			c.SetBlock(lx, minY, lz, 0, blocks.bedrock)
			for y := minY + 1; y <= topY; y++ {
				var rid uint32
				switch {
				case y == topY:
					rid = topRID
				case y >= topY-3:
					rid = subRID
				default:
					rid = blocks.stone
				}
				c.SetBlock(lx, y, lz, 0, rid)
			}

			for y := topY + 1; y <= SeaLevel; y++ {
				c.SetBlock(lx, y, lz, 0, blocks.water)
			}

			for y := minY; y <= maxY; y += 4 {
				c.SetBiome(lx, y, lz, biomeID)
			}

			if preview != nil {
				ox := wx - minCX*16
				oz := wz - minCZ*16
				if ox%previewStepX == 0 && oz%previewStepZ == 0 {
					px := ox / previewStepX
					py := oz / previewStepZ
					if px < preview.Bounds().Dx() && py < preview.Bounds().Dy() {
						preview.SetRGBA(px, py, pCol)
					}
				}
			}
		}
	}

	populateChunkFlora(c, cx, cz, &topYGrid, &biomeGrid, nearCities, blocks, biomes)
	for _, lm := range nearCities {
		stampCityInChunk(c, cx, cz, lm, blocks)
	}
	for _, lm := range landmarks {
		stampLandmarkInChunk(c, cx, cz, lm, blocks)
	}

	c.Compact()
	return c
}

func biomeNoise(lat, lon float64) float64 {
	return 2.6*math.Sin(lon*0.09+lat*0.13) +
		1.6*math.Cos(lon*0.21-lat*0.17) +
		0.9*math.Sin(lon*0.43+lat*0.37)
}

func isMajorDesert(lat, lon, jitter float64) bool {
	type desertRegion struct {
		lat, lon, rLat, rLon float64
	}
	deserts := []desertRegion{
		{lat: 23, lon: 12, rLat: 10.5, rLon: 30},  // Sahara
		{lat: 24, lon: 47, rLat: 10.0, rLon: 14},  // Arabian Desert
		{lat: 41.5, lon: 95, rLat: 5.5, rLon: 17}, // Gobi & Taklamakan
		{lat: -25, lon: 130, rLat: 7.5, rLon: 13}, // Australian Outback
		{lat: 31, lon: -111, rLat: 6.5, rLon: 7},  // Sonoran & Mojave
		{lat: -24, lon: 17, rLat: 5.5, rLon: 5.5}, // Namib & Kalahari
	}
	for _, d := range deserts {
		dLat := (lat - d.lat) / d.rLat
		dLon := (lon - d.lon) / d.rLon
		if dLat*dLat+dLon*dLon <= 1.0+jitter*0.08 {
			return true
		}
	}
	return false
}

func classifyGlobalEarthColumn(
	lat, lon, meters float64,
	b blockPalette,
	bm biomePalette,
) (biomeID, topRID, subRID uint32, pCol color.RGBA) {
	absLat := math.Abs(lat)
	jitter := biomeNoise(lat, lon)

	if meters < 0 {
		shade := uint8(min(max(int(128+meters/55.0), 26), 135))
		bio := bm.ocean
		if absLat > 68 {
			bio = bm.frozenOcean
		} else if meters < -1200 {
			bio = bm.deepOcean
		}
		return bio, b.sand, b.gravel, color.RGBA{R: 16, G: shade / 2, B: shade + 48, A: 255}
	}

	// Polar ice sheets & Greenland
	if absLat > 70+jitter*0.6 || lat < -64+jitter*0.5 || (lat > 61+jitter*0.5 && lon > -60 && lon < -15) {
		return bm.snowyPlains, b.snow, b.stone, color.RGBA{R: 236, G: 242, B: 250, A: 255}
	}

	// Alpine snow peaks & rocky mountains
	if meters >= 2600 {
		return bm.snowySlopes, b.snow, b.stone, color.RGBA{R: 244, G: 246, B: 252, A: 255}
	}
	if meters >= 1700 {
		return bm.stonyPeaks, b.andesite, b.stone, color.RGBA{R: 132, G: 126, B: 120, A: 255}
	}

	// Sandy coastal strip
	if meters < 5 {
		return bm.beach, b.sand, b.sand, color.RGBA{R: 214, G: 198, B: 140, A: 255}
	}

	// Major arid deserts
	if isMajorDesert(lat, lon, jitter) {
		return bm.desert, b.sand, b.sandstone, color.RGBA{R: 214, G: 186, B: 124, A: 255}
	}

	// Tropical rainforest (Amazon, Congo, SE Asia)
	if absLat < 12+jitter*0.8 && meters < 1100 {
		if lon > 85 && lon < 145 {
			return bm.bambooJungle, b.grass, b.dirt, color.RGBA{R: 42, G: 122, B: 52, A: 255}
		}
		return bm.jungle, b.grass, b.dirt, color.RGBA{R: 34, G: 112, B: 46, A: 255}
	}

	// Tropical savanna
	if absLat < 22+jitter*0.9 {
		return bm.savanna, b.grass, b.dirt, color.RGBA{R: 138, G: 152, B: 68, A: 255}
	}

	// Boreal snowy taiga & taiga
	if absLat > 62+jitter*0.8 {
		return bm.snowyTaiga, b.snow, b.dirt, color.RGBA{R: 190, G: 210, B: 212, A: 255}
	}
	if absLat > 54+jitter*0.9 {
		return bm.taiga, b.grass, b.dirt, color.RGBA{R: 48, G: 98, B: 66, A: 255}
	}

	// Temperate forests, birch forests (Eastern Europe / Russia) & plains
	if meters >= 450 {
		return bm.forest, b.grass, b.dirt, color.RGBA{R: 54, G: 122, B: 56, A: 255}
	}
	if lat > 48 && lon > 24 && lon < 95 && jitter > -0.4 {
		return bm.birchForest, b.grass, b.dirt, color.RGBA{R: 68, G: 138, B: 64, A: 255}
	}
	if jitter > 1.2 {
		return bm.sunflowerPlains, b.grass, b.dirt, color.RGBA{R: 98, G: 164, B: 74, A: 255}
	}
	return bm.plains, b.grass, b.dirt, color.RGBA{R: 86, G: 156, B: 74, A: 255}
}

func downsampleRGBA(src *image.RGBA, dstW, dstH int) *image.RGBA {
	dst := image.NewRGBA(image.Rect(0, 0, dstW, dstH))
	srcW := src.Bounds().Dx()
	srcH := src.Bounds().Dy()
	for y := range dstH {
		sy := (y * srcH) / dstH
		for x := range dstW {
			sx := (x * srcW) / dstW
			dst.SetRGBA(x, y, src.RGBAAt(sx, sy))
		}
	}
	return dst
}

func generateMoon(
	db columnStore,
	moonDim world.Dimension,
	moon *config.PlanetDefinition,
	blocks blockPalette,
	biomes biomePalette,
) error {
	minCX := int(math.Floor(moon.Bounds.MinX / 16.0))
	maxCX := int(math.Ceil(moon.Bounds.MaxX/16.0)) - 1
	minCZ := int(math.Floor(moon.Bounds.MinZ / 16.0))
	maxCZ := int(math.Ceil(moon.Bounds.MaxZ/16.0)) - 1

	dimRange := moonDim.Range()
	minY, err := toInt16(dimRange.Min())
	if err != nil {
		return err
	}
	maxY, err := toInt16(dimRange.Max())
	if err != nil {
		return err
	}

	baseY := MoonSurfaceY(0, 0)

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
						case y >= topY-10 && y <= topY-1 && isOreVein(wx, int(y), wz, 101):
							rid = blocks.lunarTitaniumOre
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

			// Tranquility Base pad + beacon at (0, y, 0).
			if cx == 0 && cz == 0 {
				set := makeChunkSetter(c, cx, cz)
				for dx := -3; dx <= 3; dx++ {
					for dz := -3; dz <= 3; dz++ {
						set(dx, baseY, dz, blocks.stoneBricks)
					}
				}
				set(0, baseY+1, 0, blocks.whiteConc)
				set(0, baseY+2, 0, blocks.seaLantern)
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
			if err := db.StoreColumn(pos, moonDim, &chunk.Column{Chunk: c}); err != nil {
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
	return writeCustomDimensionTablesDB(ldb, cfg)
}

func writeCustomDimensionTablesDB(ldb *leveldb.DB, cfg *config.PlanetsConfig) error {
	if cfg.Orbit.DimensionNumericID < 1000 {
		return fmt.Errorf("orbit dimension %q requires dimensionNumericId >= 1000", cfg.Orbit.DimensionID)
	}

	entries := map[string]any{}
	if existingRaw, err := ldb.Get([]byte("DimensionNameIdTable"), nil); err == nil {
		var decoded map[string]any
		if err := nbt.UnmarshalEncoding(existingRaw, &decoded, nbt.LittleEndian); err != nil {
			return fmt.Errorf("unmarshal existing DimensionNameIdTable: %w", err)
		}
		if existingEntries, ok := decoded["entries"].(map[string]any); ok {
			maps.Copy(entries, existingEntries)
		}
	} else if !errors.Is(err, leveldb.ErrNotFound) {
		return fmt.Errorf("read existing DimensionNameIdTable: %w", err)
	}

	setDim := func(name string, id int32) error {
		if existing, ok := entries[name]; ok {
			if existingID, ok := existing.(int32); ok && existingID != id {
				return fmt.Errorf("dimension %q ID conflict in existing world: have %d, config wants %d", name, existingID, id)
			}
		}
		entries[name] = id
		return nil
	}

	if err := setDim(cfg.Orbit.DimensionID, cfg.Orbit.DimensionNumericID); err != nil {
		return err
	}
	for _, p := range cfg.Planets {
		if p.DimensionID == "minecraft:overworld" {
			continue
		}
		if p.DimensionNumericID < 1000 {
			return fmt.Errorf("planet %q dimension %q requires dimensionNumericId >= 1000", p.ID, p.DimensionID)
		}
		if err := setDim(p.DimensionID, p.DimensionNumericID); err != nil {
			return err
		}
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
		exists, err := ldb.Has([]byte(dimName), nil)
		if err != nil {
			return fmt.Errorf("check dimension entry %s: %w", dimName, err)
		}
		if exists {
			continue
		}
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
	bpRefs := []packRef{{PackID: BehaviorPackUUID, Version: [3]int{0, 2, 0}}}
	rpRefs := []packRef{{PackID: ResourcePackUUID, Version: [3]int{0, 2, 0}}}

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
