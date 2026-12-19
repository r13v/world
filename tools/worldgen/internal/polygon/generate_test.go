package polygon

import (
	"log/slog"
	"math"
	"path/filepath"
	"testing"

	"github.com/df-mc/dragonfly/server/block"
	"github.com/df-mc/dragonfly/server/world"
	"github.com/df-mc/dragonfly/server/world/chunk"
	"github.com/df-mc/dragonfly/server/world/mcdb"
	"github.com/df-mc/goleveldb/leveldb"
	"github.com/df-mc/goleveldb/leveldb/opt"
	"github.com/sandertv/gophertunnel/minecraft/nbt"

	"github.com/rustam/world/tools/worldgen/internal/config"
)

type syntheticGlobalDEM struct{}

func (syntheticGlobalDEM) ElevationMeters(lat, lon float64) float64 {
	if lat > 20 && lat < 60 && lon > -10 && lon < 50 {
		return 120.0
	}
	return -400.0
}

func TestGenerateEarthMoonMarsAndCustomDimensions(t *testing.T) {
	tmp := t.TempDir()
	worldDir := filepath.Join(tmp, "world")
	outZip := filepath.Join(tmp, "earth-moon-mars.mcworld")
	previewPNG := filepath.Join(tmp, "preview.png")
	earthTexPNG := filepath.Join(tmp, "planet_earth.png")

	cfg := &config.PlanetsConfig{
		Orbit: config.OrbitDimensionConfig{
			DimensionID:        "world:orbit",
			DimensionNumericID: OrbitDimID,
			Spawn:              config.Vec3{X: 0, Y: 65, Z: 0},
			FogID:              "world:orbit_fog",
			FogUserID:          "world_orbit",
		},
		Planets: []config.PlanetDefinition{
			{
				ID:          "earth",
				DimensionID: "minecraft:overworld",
				Bounds:      config.PlanetBounds{MinX: -64, MaxX: 64, MinZ: -32, MaxZ: 32},
				GeoBounds:   config.GeoBounds{MinLat: -90, MaxLat: 90, MinLon: -180, MaxLon: 180},
			},
			{
				ID:                 "moon",
				DimensionID:        "world:moon",
				DimensionNumericID: MoonDimID,
				Bounds:             config.PlanetBounds{MinX: -16, MaxX: 16, MinZ: -16, MaxZ: 16},
				GeoBounds:          config.GeoBounds{MinLat: -90, MaxLat: 90, MinLon: -180, MaxLon: 180},
			},
			{
				ID:                 "mars",
				DimensionID:        "world:mars",
				DimensionNumericID: MarsDimID,
				Bounds:             config.PlanetBounds{MinX: -16, MaxX: 16, MinZ: -16, MaxZ: 16},
				GeoBounds:          config.GeoBounds{MinLat: -90, MaxLat: 90, MinLon: -180, MaxLon: 180},
			},
			{
				ID:                 "venus",
				DimensionID:        "world:venus",
				DimensionNumericID: VenusDimID,
				Bounds:             config.PlanetBounds{MinX: -16, MaxX: 16, MinZ: -16, MaxZ: 16},
				GeoBounds:          config.GeoBounds{MinLat: -90, MaxLat: 90, MinLon: -180, MaxLon: 180},
			},
			{
				ID:                 "jupiter",
				DimensionID:        "world:jupiter",
				DimensionNumericID: JupiterDimID,
				Bounds:             config.PlanetBounds{MinX: -16, MaxX: 16, MinZ: -16, MaxZ: 16},
				GeoBounds:          config.GeoBounds{MinLat: -90, MaxLat: 90, MinLon: -180, MaxLon: 180},
			},
		},
	}

	landmarks := []config.LandmarkDefinition{
		{ID: "paris", Name: "Paris", PlanetID: "earth", Lat: 48.8584, Lon: 2.2945, Kind: "eiffel_tower", CityStyle: "europe", CityRadius: 24},
		{ID: "giza", Name: "Giza", PlanetID: "earth", Lat: 29.9792, Lon: 31.1342, Kind: "pyramid", CityStyle: "desert", CityRadius: 22},
	}

	err := Generate(Options{
		WorldName:       "M6 Offline Test",
		WorldDir:        worldDir,
		OutputZip:       outZip,
		PreviewPNG:      previewPNG,
		EarthTexturePNG: earthTexPNG,
		Config:          cfg,
		Landmarks:       landmarks,
		EarthDEM:        syntheticGlobalDEM{},
	})
	if err != nil {
		t.Fatalf("Generate failed: %v", err)
	}

	db, err := mcdb.Config{Log: slog.New(slog.DiscardHandler)}.Open(worldDir)
	if err != nil {
		t.Fatalf("reopen mcdb: %v", err)
	}

	seaLanternRID := world.BlockRuntimeID(block.SeaLantern{})
	lunarOreRID := world.BlockRuntimeID(lunarTitaniumBlock)
	marsOreRID := world.BlockRuntimeID(marsCrimsonBlock)
	venusOreRID := world.BlockRuntimeID(venusSulfurBlock)

	countRID := func(c *chunk.Chunk, target uint32) int {
		count := 0
		for lx := range uint8(16) {
			for lz := range uint8(16) {
				for y := int16(50); y <= int16(100); y++ {
					if c.Block(lx, y, lz, 0) == target {
						count++
					}
				}
			}
		}
		return count
	}

	// Verify Eiffel Tower beacon on Earth.
	earth, _ := cfg.PlanetByID("earth")
	pxF, pzF := config.GeoToSurface(earth, 48.8584, 2.2945)
	parisX, parisZ := int(math.Round(pxF)), int(math.Round(pzF))
	parisCX := int32(math.Floor(float64(parisX) / 16.0))
	parisCZ := int32(math.Floor(float64(parisZ) / 16.0))
	parisCol, err := db.LoadColumn(world.ChunkPos{parisCX, parisCZ}, world.Overworld)
	if err != nil {
		t.Fatalf("load Paris chunk: %v", err)
	}
	lx := uint8((parisX - int(parisCX)*16) & 0xf)
	lz := uint8((parisZ - int(parisCZ)*16) & 0xf)
	parisGround := ElevationToBlockY(syntheticGlobalDEM{}.ElevationMeters(48.8584, 2.2945))
	if got := parisCol.Chunk.Block(lx, parisGround+46, lz, 0); got != seaLanternRID {
		t.Fatalf("Eiffel Tower beacon mismatch: got %d want sea_lantern (%d)", got, seaLanternRID)
	}

	// Verify Moon custom dimension chunk (0, 0) + lunar titanium ore veins.
	moonDim, ok := world.DimensionByID(int(MoonDimID))
	if !ok {
		t.Fatalf("moon dimension %d not registered", MoonDimID)
	}
	moonCol, err := db.LoadColumn(world.ChunkPos{0, 0}, moonDim)
	if err != nil {
		t.Fatalf("load Moon chunk: %v", err)
	}
	if got := moonCol.Chunk.Block(0, MoonSurfaceY(0, 0)+2, 0, 0); got != seaLanternRID {
		t.Fatalf("Moon base beacon mismatch: got %d want sea_lantern (%d)", got, seaLanternRID)
	}
	if countRID(moonCol.Chunk, lunarOreRID) == 0 {
		t.Fatalf("expected custom %s veins in Moon chunk (0,0)", LunarTitaniumOreID)
	}

	// Verify Mars custom dimension chunk (0, 0) + Ares Outpost + crimson ore veins.
	marsDim, ok := world.DimensionByID(int(MarsDimID))
	if !ok {
		t.Fatalf("mars dimension %d not registered", MarsDimID)
	}
	marsCol, err := db.LoadColumn(world.ChunkPos{0, 0}, marsDim)
	if err != nil {
		t.Fatalf("load Mars chunk: %v", err)
	}
	if got := marsCol.Chunk.Block(0, MarsSurfaceY(0, 0)+1, 0, 0); got != seaLanternRID {
		t.Fatalf("Mars outpost beacon mismatch: got %d want sea_lantern (%d)", got, seaLanternRID)
	}
	if countRID(marsCol.Chunk, marsOreRID) == 0 {
		t.Fatalf("expected custom %s veins in Mars chunk (0,0)", MarsCrimsonOreID)
	}

	// Verify Venus custom dimension chunk (0, 0) + Venera Dome + sulfur ore veins.
	venusDim, ok := world.DimensionByID(int(VenusDimID))
	if !ok {
		t.Fatalf("venus dimension %d not registered", VenusDimID)
	}
	venusCol, err := db.LoadColumn(world.ChunkPos{0, 0}, venusDim)
	if err != nil {
		t.Fatalf("load Venus chunk: %v", err)
	}
	if got := venusCol.Chunk.Block(0, VenusSurfaceY(0, 0)+1, 0, 0); got != seaLanternRID {
		t.Fatalf("Venus dome beacon mismatch: got %d want sea_lantern (%d)", got, seaLanternRID)
	}
	if countRID(venusCol.Chunk, venusOreRID) == 0 {
		t.Fatalf("expected custom %s veins in Venus chunk (0,0)", VenusSulfurOreID)
	}

	// Verify Jupiter custom dimension chunk (0, 0) + flush Cloud City landing pad.
	jupiterDim, ok := world.DimensionByID(int(JupiterDimID))
	if !ok {
		t.Fatalf("jupiter dimension %d not registered", JupiterDimID)
	}
	jupiterCol, err := db.LoadColumn(world.ChunkPos{0, 0}, jupiterDim)
	if err != nil {
		t.Fatalf("load Jupiter chunk: %v", err)
	}
	if got := jupiterCol.Chunk.Block(0, jupiterDeckY, 0, 0); got != seaLanternRID {
		t.Fatalf("Jupiter Cloud City pad center mismatch: got %d want sea_lantern (%d)", got, seaLanternRID)
	}
	if got := jupiterCol.Chunk.Block(0, jupiterDeckY+1, 0, 0); got != world.BlockRuntimeID(block.Air{}) {
		t.Fatalf("Jupiter Cloud City pad center must be clear air above deck, got rid=%d", got)
	}

	if err := db.Close(); err != nil {
		t.Fatalf("close mcdb: %v", err)
	}

	// Verify DimensionNameIdTable NBT registers Moon (1000), Orbit (1001), Mars (1002), Venus (1003), Jupiter (1004).
	ldb, err := leveldb.OpenFile(filepath.Join(worldDir, "db"), &opt.Options{ReadOnly: true})
	if err != nil {
		t.Fatalf("open raw leveldb: %v", err)
	}
	defer func() { _ = ldb.Close() }()

	rawTable, err := ldb.Get([]byte("DimensionNameIdTable"), nil)
	if err != nil {
		t.Fatalf("get DimensionNameIdTable: %v", err)
	}
	var decoded map[string]any
	if err := nbt.UnmarshalEncoding(rawTable, &decoded, nbt.LittleEndian); err != nil {
		t.Fatalf("unmarshal DimensionNameIdTable: %v", err)
	}
	entries, ok := decoded["entries"].(map[string]any)
	if !ok {
		t.Fatalf("DimensionNameIdTable missing entries map: %#v", decoded)
	}
	if entries["world:moon"] != MoonDimID ||
		entries["world:orbit"] != OrbitDimID ||
		entries["world:mars"] != MarsDimID ||
		entries["world:venus"] != VenusDimID ||
		entries["world:jupiter"] != JupiterDimID {
		t.Fatalf("unexpected custom dimension IDs: %#v", entries)
	}
}
