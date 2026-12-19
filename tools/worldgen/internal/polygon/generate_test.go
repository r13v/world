package polygon

import (
	"log/slog"
	"math"
	"path/filepath"
	"testing"

	"github.com/df-mc/dragonfly/server/block"
	"github.com/df-mc/dragonfly/server/world"
	"github.com/df-mc/dragonfly/server/world/mcdb"
	"github.com/df-mc/goleveldb/leveldb"
	"github.com/df-mc/goleveldb/leveldb/opt"
	"github.com/sandertv/gophertunnel/minecraft/nbt"

	"github.com/rustam/world/tools/worldgen/internal/config"
)

type syntheticJapanDEM struct{}

func (syntheticJapanDEM) ElevationMeters(lat, lon float64) float64 {
	// Synthetic Mt. Fuji peak at (35.36, 138.73), Tokyo coastal plain at (35.66, 139.75), ocean east of 140.0.
	if lon > 140.0 {
		return -500
	}
	dFuji := math.Hypot(lat-35.36, lon-138.73)
	if dFuji < 0.25 {
		return 3776.0 * (1.0 - dFuji/0.25)
	}
	return 35.0
}

func TestGeneratePolygonAndMoonCustomDimension(t *testing.T) {
	tmp := t.TempDir()
	worldDir := filepath.Join(tmp, "world")
	outZip := filepath.Join(tmp, "polygon.mcworld")
	previewPNG := filepath.Join(tmp, "preview.png")

	// Compact 4x4 chunk test bounds for fast offline verification.
	cfg := &config.PlanetsConfig{
		Orbit: config.OrbitDimensionConfig{
			DimensionID: "world:orbit",
			Spawn:       config.Vec3{X: 0, Y: 65, Z: 0},
			FogID:       "world:orbit_fog",
			FogUserID:   "world_orbit",
		},
		Planets: []config.PlanetDefinition{
			{
				ID:          "earth",
				DimensionID: "minecraft:overworld",
				Bounds:      config.PlanetBounds{MinX: -32, MaxX: 32, MinZ: -32, MaxZ: 32},
				GeoBounds:   config.GeoBounds{MinLat: 34.8, MaxLat: 36.0, MinLon: 138.2, MaxLon: 140.4},
			},
			{
				ID:          "moon",
				DimensionID: "world:moon",
				Bounds:      config.PlanetBounds{MinX: -16, MaxX: 16, MinZ: -16, MaxZ: 16},
				GeoBounds:   config.GeoBounds{MinLat: -90, MaxLat: 90, MinLon: -180, MaxLon: 180},
			},
		},
	}

	err := Generate(Options{
		WorldName:  "M3 Offline Test",
		WorldDir:   worldDir,
		OutputZip:  outZip,
		PreviewPNG: previewPNG,
		Config:     cfg,
		EarthDEM:   syntheticJapanDEM{},
	})
	if err != nil {
		t.Fatalf("Generate failed: %v", err)
	}

	// Verify Earth + Moon chunks reopen cleanly via mcdb.
	db, err := mcdb.Config{Log: slog.New(slog.DiscardHandler)}.Open(worldDir)
	if err != nil {
		t.Fatalf("reopen mcdb: %v", err)
	}

	earth, _ := cfg.PlanetByID("earth")
	txF, tzF := config.GeoToSurface(earth, TokyoTowerLat, TokyoTowerLon)
	towerX, towerZ := int(math.Round(txF)), int(math.Round(tzF))
	towerCX := int32(math.Floor(float64(towerX) / 16.0))
	towerCZ := int32(math.Floor(float64(towerZ) / 16.0))
	towerCol, err := db.LoadColumn(world.ChunkPos{towerCX, towerCZ}, world.Overworld)
	if err != nil {
		t.Fatalf("load Tokyo Tower chunk: %v", err)
	}
	localX := towerX - int(towerCX)*16
	localZ := towerZ - int(towerCZ)*16
	if localX < 0 || localX > 15 || localZ < 0 || localZ > 15 {
		t.Fatalf("invalid local coords (%d, %d)", localX, localZ)
	}
	lx := uint8(localX & 0xf)
	lz := uint8(localZ & 0xf)
	seaLanternRID := world.BlockRuntimeID(block.SeaLantern{})
	groundY := ElevationToBlockY(syntheticJapanDEM{}.ElevationMeters(TokyoTowerLat, TokyoTowerLon))
	if got := towerCol.Chunk.Block(lx, groundY+45, lz, 0); got != seaLanternRID {
		t.Fatalf("Tokyo Tower tip mismatch: got %d want sea_lantern (%d)", got, seaLanternRID)
	}

	// Verify Moon custom dimension chunk (0, 0) has regolith & beacon.
	moonCol, err := db.LoadColumn(world.ChunkPos{0, 0}, moonDimInstance)
	if err != nil {
		t.Fatalf("load Moon chunk (0,0): %v", err)
	}
	moonY := MoonSurfaceY(0, 0)
	if got := moonCol.Chunk.Block(1, moonY+2, 1, 0); got != seaLanternRID {
		t.Fatalf("Moon beacon mismatch: got %d want sea_lantern (%d)", got, seaLanternRID)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("close mcdb: %v", err)
	}

	// Verify DimensionNameIdTable NBT in raw LevelDB matches Bedrock 26.x layout.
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
	if entries["world:moon"] != MoonDimID || entries["world:orbit"] != OrbitDimID {
		t.Fatalf("unexpected custom dimension IDs: %#v", entries)
	}
}
