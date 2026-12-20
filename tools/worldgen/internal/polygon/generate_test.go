package polygon

import (
	"bytes"
	"log/slog"
	"math"
	"os"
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

func TestPatchPlanetsAddsSaturnAndEuropaWithoutClobberingExistingData(t *testing.T) {
	tmp := t.TempDir()
	worldDir := filepath.Join(tmp, "world")

	baseCfg := &config.PlanetsConfig{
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
				Bounds:      config.PlanetBounds{MinX: -16, MaxX: 16, MinZ: -16, MaxZ: 16},
				GeoBounds:   config.GeoBounds{MinLat: -90, MaxLat: 90, MinLon: -180, MaxLon: 180},
			},
			{
				ID:                 "moon",
				DimensionID:        "world:moon",
				DimensionNumericID: MoonDimID,
				Bounds:             config.PlanetBounds{MinX: -16, MaxX: 16, MinZ: -16, MaxZ: 16},
				GeoBounds:          config.GeoBounds{MinLat: -90, MaxLat: 90, MinLon: -180, MaxLon: 180},
			},
		},
	}

	if err := Generate(Options{
		WorldName: "Patch Base Test",
		WorldDir:  worldDir,
		Config:    baseCfg,
		EarthDEM:  syntheticGlobalDEM{},
	}); err != nil {
		t.Fatalf("Generate base world failed: %v", err)
	}

	// Write a sentinel NBT payload into world:moon to verify PatchPlanets preserves existing dimension entries.
	sentinel := []byte("sentinel-moon-limbo")
	ldbWrite, err := leveldb.OpenFile(filepath.Join(worldDir, "db"), nil)
	if err != nil {
		t.Fatalf("open leveldb for sentinel: %v", err)
	}
	if err := ldbWrite.Put([]byte("world:moon"), sentinel, nil); err != nil {
		_ = ldbWrite.Close()
		t.Fatalf("put sentinel: %v", err)
	}
	if err := ldbWrite.Close(); err != nil {
		t.Fatalf("close leveldb: %v", err)
	}

	expandedCfg := &config.PlanetsConfig{
		Orbit: baseCfg.Orbit,
		Planets: append(append([]config.PlanetDefinition{}, baseCfg.Planets...),
			config.PlanetDefinition{
				ID:                 "saturn",
				DimensionID:        "world:saturn",
				DimensionNumericID: SaturnDimID,
				Bounds:             config.PlanetBounds{MinX: -16, MaxX: 16, MinZ: -16, MaxZ: 16},
				GeoBounds:          config.GeoBounds{MinLat: -90, MaxLat: 90, MinLon: -180, MaxLon: 180},
			},
			config.PlanetDefinition{
				ID:                 "europa",
				DimensionID:        "world:europa",
				DimensionNumericID: EuropaDimID,
				Bounds:             config.PlanetBounds{MinX: -16, MaxX: 16, MinZ: -16, MaxZ: 16},
				GeoBounds:          config.GeoBounds{MinLat: -90, MaxLat: 90, MinLon: -180, MaxLon: 180},
			},
		),
	}

	// Record level.dat bytes + plant a stale pack file to verify PatchPlanets leaves level.dat
	// untouched byte-for-byte while cleaning stale pack files.
	levelDatPath := filepath.Join(worldDir, "level.dat")
	levelDatBefore, err := os.ReadFile(levelDatPath) //nolint:gosec // Test temp directory path.
	if err != nil {
		t.Fatalf("read level.dat before patch: %v", err)
	}
	stalePackFile := filepath.Join(worldDir, "behavior_packs", "world_bp", "stale_old.json")
	if err := os.MkdirAll(filepath.Dir(stalePackFile), 0o750); err != nil {
		t.Fatalf("mkdir stale pack dir: %v", err)
	}
	if err := os.WriteFile(stalePackFile, []byte("{}"), 0o600); err != nil {
		t.Fatalf("write stale pack file: %v", err)
	}
	freshBP := filepath.Join(tmp, "fresh_bp")
	if err := os.MkdirAll(freshBP, 0o750); err != nil {
		t.Fatalf("mkdir fresh bp: %v", err)
	}
	if err := os.WriteFile(filepath.Join(freshBP, "manifest.json"), []byte(`{"ok":true}`), 0o600); err != nil {
		t.Fatalf("write fresh manifest: %v", err)
	}

	if err := PatchPlanets(PatchOptions{
		WorldDir:        worldDir,
		Config:          expandedCfg,
		PlanetIDs:       []string{"saturn", "europa", "saturn"},
		BehaviorPackDir: freshBP,
	}); err != nil {
		t.Fatalf("PatchPlanets failed: %v", err)
	}

	levelDatAfter, err := os.ReadFile(levelDatPath) //nolint:gosec // Test temp directory path.
	if err != nil {
		t.Fatalf("read level.dat after patch: %v", err)
	}
	if !bytes.Equal(levelDatBefore, levelDatAfter) {
		t.Fatalf("PatchPlanets modified level.dat (before %d bytes, after %d bytes)", len(levelDatBefore), len(levelDatAfter))
	}
	if _, err := os.Stat(stalePackFile); !os.IsNotExist(err) {
		t.Fatalf("stale pack file was not removed during PatchPlanets pack sync")
	}

	db, err := mcdb.Config{Log: slog.New(slog.DiscardHandler)}.Open(worldDir)
	if err != nil {
		t.Fatalf("reopen patched mcdb: %v", err)
	}
	seaLanternRID := world.BlockRuntimeID(block.SeaLantern{})
	waterRID := world.BlockRuntimeID(block.Water{Still: true, Depth: 8})

	// Existing Earth chunk must still exist.
	if _, err := db.LoadColumn(world.ChunkPos{0, 0}, world.Overworld); err != nil {
		t.Fatalf("existing Overworld chunk lost after patch: %v", err)
	}

	saturnDim, ok := world.DimensionByID(int(SaturnDimID))
	if !ok {
		t.Fatalf("saturn dimension %d not registered", SaturnDimID)
	}
	saturnCol, err := db.LoadColumn(world.ChunkPos{0, 0}, saturnDim)
	if err != nil {
		t.Fatalf("load patched Saturn chunk: %v", err)
	}
	if got := saturnCol.Chunk.Block(0, saturnDeckY, 0, 0); got != seaLanternRID {
		t.Fatalf("Saturn Ring Station center mismatch: got %d want sea_lantern (%d)", got, seaLanternRID)
	}

	europaDim, ok := world.DimensionByID(int(EuropaDimID))
	if !ok {
		t.Fatalf("europa dimension %d not registered", EuropaDimID)
	}
	europaCol, err := db.LoadColumn(world.ChunkPos{0, 0}, europaDim)
	if err != nil {
		t.Fatalf("load patched Europa chunk: %v", err)
	}
	if got := europaCol.Chunk.Block(0, 74, 0, 0); got != seaLanternRID {
		t.Fatalf("Europa Ice Base center mismatch: got %d want sea_lantern (%d)", got, seaLanternRID)
	}
	airRID := world.BlockRuntimeID(block.Air{})
	if got := europaCol.Chunk.Block(0, 75, 9, 0); got != airRID {
		t.Fatalf("Europa Ice Base airlock doorway must be air (%d), got %d", airRID, got)
	}
	if got := europaCol.Chunk.Block(5, 60, 0, 0); got != waterRID {
		t.Fatalf("Europa subsurface ocean mismatch at (5,60,0): got %d want water (%d)", got, waterRID)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("close patched mcdb: %v", err)
	}

	ldb, err := leveldb.OpenFile(filepath.Join(worldDir, "db"), &opt.Options{ReadOnly: true})
	if err != nil {
		t.Fatalf("open patched raw leveldb: %v", err)
	}
	defer func() { _ = ldb.Close() }()

	gotSentinel, err := ldb.Get([]byte("world:moon"), nil)
	if err != nil || string(gotSentinel) != string(sentinel) {
		t.Fatalf("existing world:moon entry was clobbered: got %q err=%v", string(gotSentinel), err)
	}

	rawTable, err := ldb.Get([]byte("DimensionNameIdTable"), nil)
	if err != nil {
		t.Fatalf("get patched DimensionNameIdTable: %v", err)
	}
	var decoded map[string]any
	if err := nbt.UnmarshalEncoding(rawTable, &decoded, nbt.LittleEndian); err != nil {
		t.Fatalf("unmarshal patched DimensionNameIdTable: %v", err)
	}
	entries, ok := decoded["entries"].(map[string]any)
	if !ok {
		t.Fatalf("patched DimensionNameIdTable missing entries map: %#v", decoded)
	}
	if entries["world:saturn"] != SaturnDimID || entries["world:europa"] != EuropaDimID {
		t.Fatalf("missing saturn/europa in DimensionNameIdTable: %#v", entries)
	}
}

func TestEarthAtlasMapAndStructureRoundTrip(t *testing.T) {
	tmp := t.TempDir()
	worldDir := filepath.Join(tmp, "world")
	if err := os.MkdirAll(filepath.Join(worldDir, "db"), 0o750); err != nil {
		t.Fatalf("mkdir db: %v", err)
	}
	if err := os.WriteFile(filepath.Join(worldDir, "level.dat"), []byte("dummy"), 0o600); err != nil {
		t.Fatalf("write dummy level.dat: %v", err)
	}
	structPath := filepath.Join(tmp, "earth_atlas_drop.mcstructure")

	if err := PatchEarthAtlas(worldDir, "", structPath, nil); err != nil {
		t.Fatalf("PatchEarthAtlas failed: %v", err)
	}

	ldb, err := leveldb.OpenFile(filepath.Join(worldDir, "db"), &opt.Options{ReadOnly: true})
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer func() { _ = ldb.Close() }()

	rawMap, err := ldb.Get([]byte("map_9001001"), nil)
	if err != nil {
		t.Fatalf("missing map_9001001: %v", err)
	}
	var mapNBT map[string]any
	if err := nbt.UnmarshalEncoding(rawMap, &mapNBT, nbt.LittleEndian); err != nil {
		t.Fatalf("unmarshal map_9001001: %v", err)
	}
	colors, ok := mapNBT["colors"].([65536]uint8)
	if !ok || colors[0] == 0 {
		t.Fatalf("expected TAG_Byte_Array [65536]uint8 in colors, got %T", mapNBT["colors"])
	}
	if len(rawMap) != 65732 {
		t.Fatalf("expected canonical 65732-byte Bedrock map NBT payload, got %d bytes", len(rawMap))
	}
	if mapNBT["mapLocked"] != uint8(1) || mapNBT["fullyExplored"] != uint8(1) || mapNBT["mapId"] != EarthAtlasMapID {
		t.Fatalf("unexpected map metadata: locked=%v explored=%v id=%v", mapNBT["mapLocked"], mapNBT["fullyExplored"], mapNBT["mapId"])
	}

	rawStruct, err := os.ReadFile(structPath) //nolint:gosec // Test temp file path.
	if err != nil {
		t.Fatalf("read mcstructure: %v", err)
	}
	var structNBT map[string]any
	if err := nbt.UnmarshalEncoding(rawStruct, &structNBT, nbt.LittleEndian); err != nil {
		t.Fatalf("unmarshal mcstructure: %v", err)
	}
	if structNBT["format_version"] != int32(1) {
		t.Fatalf("unexpected structure format_version: %v", structNBT["format_version"])
	}
}
