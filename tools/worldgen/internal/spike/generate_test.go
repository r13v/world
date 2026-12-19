package spike

import (
	"archive/zip"
	"log/slog"
	"path/filepath"
	"testing"

	"github.com/df-mc/dragonfly/server/block"
	"github.com/df-mc/dragonfly/server/world"
	"github.com/df-mc/dragonfly/server/world/biome"
	"github.com/df-mc/dragonfly/server/world/mcdb"
)

func TestGenerateRoundTrip(t *testing.T) {
	tmp := t.TempDir()
	worldDir := filepath.Join(tmp, "world")
	outZip := filepath.Join(tmp, "spike-1c.mcworld")

	err := Generate(Options{
		WorldName:  "Spike 1C Test",
		WorldDir:   worldDir,
		OutputZip:  outZip,
		AttachPack: true,
	})
	if err != nil {
		t.Fatalf("Generate failed: %v", err)
	}

	db, err := mcdb.Config{
		Log: slog.New(slog.DiscardHandler),
	}.Open(worldDir)
	if err != nil {
		t.Fatalf("reopen mcdb failed: %v", err)
	}
	defer func() {
		if cerr := db.Close(); cerr != nil {
			t.Errorf("close mcdb: %v", cerr)
		}
	}()

	settings := db.Settings()
	if settings.Name != "Spike 1C Test" {
		t.Fatalf("unexpected world name: got %q", settings.Name)
	}

	bedrockRID := world.BlockRuntimeID(block.Bedrock{})
	stoneRID := world.BlockRuntimeID(block.Stone{})
	grassRID := world.BlockRuntimeID(block.Grass{})
	waterRID := world.BlockRuntimeID(block.Water{Still: true, Depth: 8})
	plainsID, err := toBiomeID(biome.Plains{}.EncodeBiome())
	if err != nil {
		t.Fatalf("plains biome id: %v", err)
	}
	oceanID, err := toBiomeID(biome.Ocean{}.EncodeBiome())
	if err != nil {
		t.Fatalf("ocean biome id: %v", err)
	}

	// Verify all 16 chunks load cleanly.
	for cx := MinChunkCoord; cx <= MaxChunkCoord; cx++ {
		for cz := MinChunkCoord; cz <= MaxChunkCoord; cz++ {
			col, err := db.LoadColumn(world.ChunkPos{int32(cx), int32(cz)}, world.Overworld)
			if err != nil {
				t.Fatalf("LoadColumn(%d, %d) failed: %v", cx, cz, err)
			}
			if got := col.Chunk.Block(0, -64, 0, 0); got != bedrockRID {
				t.Fatalf("chunk (%d, %d) bedrock mismatch: got %d want %d", cx, cz, got, bedrockRID)
			}
		}
	}

	// Verify island center (0, 0) has grass + stone pillar + plains biome.
	originCol, err := db.LoadColumn(world.ChunkPos{0, 0}, world.Overworld)
	if err != nil {
		t.Fatalf("load origin chunk: %v", err)
	}
	originTop := SurfaceHeight(0, 0)
	if got := originCol.Chunk.Block(0, originTop, 0, 0); got != grassRID {
		t.Fatalf("origin surface mismatch: got %d want grass (%d)", got, grassRID)
	}
	if got := originCol.Chunk.Block(0, originTop+4, 0, 0); got != stoneRID {
		t.Fatalf("origin pillar top mismatch: got %d want stone (%d)", got, stoneRID)
	}
	if got := originCol.Chunk.Biome(0, originTop, 0); got != plainsID {
		t.Fatalf("origin biome mismatch: got %d want plains (%d)", got, plainsID)
	}

	// Verify outer corner (-32, -32) is underwater ocean.
	cornerCol, err := db.LoadColumn(world.ChunkPos{MinChunkCoord, MinChunkCoord}, world.Overworld)
	if err != nil {
		t.Fatalf("load corner chunk: %v", err)
	}
	if got := cornerCol.Chunk.Block(0, SeaLevel, 0, 0); got != waterRID {
		t.Fatalf("corner sea level mismatch: got %d want water (%d)", got, waterRID)
	}
	if got := cornerCol.Chunk.Biome(0, SeaLevel, 0); got != oceanID {
		t.Fatalf("corner biome mismatch: got %d want ocean (%d)", got, oceanID)
	}

	// Verify .mcworld zip contains required Bedrock world files.
	zr, err := zip.OpenReader(outZip)
	if err != nil {
		t.Fatalf("open mcworld zip: %v", err)
	}
	defer func() {
		if cerr := zr.Close(); cerr != nil {
			t.Errorf("close zip reader: %v", cerr)
		}
	}()

	entries := make(map[string]bool, len(zr.File))
	for _, f := range zr.File {
		entries[f.Name] = true
	}
	for _, required := range []string{
		"level.dat",
		"levelname.txt",
		"db/CURRENT",
		"world_behavior_packs.json",
		"world_resource_packs.json",
	} {
		if !entries[required] {
			t.Fatalf("mcworld missing required entry %q", required)
		}
	}
}
