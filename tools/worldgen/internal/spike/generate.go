// Package spike implements the M1 Spike 1C minimal Bedrock LevelDB world generator.
package spike

import (
	"archive/zip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"math"
	"os"
	"path/filepath"

	"github.com/df-mc/dragonfly/server/block"
	"github.com/df-mc/dragonfly/server/block/cube"
	"github.com/df-mc/dragonfly/server/world"
	"github.com/df-mc/dragonfly/server/world/biome"
	"github.com/df-mc/dragonfly/server/world/chunk"
	"github.com/df-mc/dragonfly/server/world/mcdb"
)

const (
	// MinChunkCoord is the inclusive lower chunk coordinate of the 4x4 grid.
	MinChunkCoord = -2
	// MaxChunkCoord is the inclusive upper chunk coordinate of the 4x4 grid.
	MaxChunkCoord = 1

	// SeaLevel is the ocean water surface height in blocks.
	SeaLevel int16 = 62

	// BehaviorPackUUID matches addon/packs/BP/manifest.json.
	BehaviorPackUUID = "98991973-fb17-450f-a372-a70e0cf752f3"
	// ResourcePackUUID matches addon/packs/RP/manifest.json.
	ResourcePackUUID = "f4df435d-65bf-4b2d-af54-9a53303e8ed9"
)

// Options configures Spike 1C world generation.
type Options struct {
	WorldName       string
	WorldDir        string
	OutputZip       string
	BehaviorPackDir string
	ResourcePackDir string
	AttachPack      bool
}

type packRef struct {
	PackID  string `json:"pack_id"`
	Version [3]int `json:"version"`
}

// SurfaceHeight returns the deterministic island terrain elevation at world (x, z).
func SurfaceHeight(x, z int) int16 {
	dist := math.Hypot(float64(x), float64(z))
	peak := 18.0 * math.Exp(-(dist*dist)/(22.0*22.0))
	ridge := 2.5 * math.Sin(float64(x)*0.18) * math.Cos(float64(z)*0.18)
	base := float64(SeaLevel) - 4.0
	return int16(math.Round(base + peak + ridge))
}

// Generate writes a 4x4 chunk Bedrock LevelDB world and optionally packs it into a .mcworld archive.
func Generate(opts Options) error {
	if opts.WorldDir == "" {
		return errors.New("world directory is required")
	}
	if opts.WorldName == "" {
		opts.WorldName = "World Planets (Spike 1C)"
	}

	if err := os.RemoveAll(opts.WorldDir); err != nil {
		return fmt.Errorf("clean world dir: %w", err)
	}
	if err := os.MkdirAll(opts.WorldDir, 0o750); err != nil {
		return fmt.Errorf("create world dir: %w", err)
	}

	if err := writeLevelDB(opts); err != nil {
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

	if opts.AttachPack {
		if err := writePackRefs(opts.WorldDir); err != nil {
			return err
		}
	}

	if opts.OutputZip != "" {
		if err := packMCWorld(opts.WorldDir, opts.OutputZip); err != nil {
			return err
		}
	}
	return nil
}

func writeLevelDB(opts Options) (retErr error) {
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

	bedrockRID := world.BlockRuntimeID(block.Bedrock{})
	stoneRID := world.BlockRuntimeID(block.Stone{})
	dirtRID := world.BlockRuntimeID(block.Dirt{})
	grassRID := world.BlockRuntimeID(block.Grass{})
	sandRID := world.BlockRuntimeID(block.Sand{})
	waterRID := world.BlockRuntimeID(block.Water{Still: true, Depth: 8})

	plainsID, err := toBiomeID(biome.Plains{}.EncodeBiome())
	if err != nil {
		return err
	}
	beachID, err := toBiomeID(biome.Beach{}.EncodeBiome())
	if err != nil {
		return err
	}
	oceanID, err := toBiomeID(biome.Ocean{}.EncodeBiome())
	if err != nil {
		return err
	}

	dimRange := world.Overworld.Range()
	minY, err := toInt16(dimRange.Min())
	if err != nil {
		return err
	}
	maxY, err := toInt16(dimRange.Max())
	if err != nil {
		return err
	}

	for cx := MinChunkCoord; cx <= MaxChunkCoord; cx++ {
		for cz := MinChunkCoord; cz <= MaxChunkCoord; cz++ {
			c := chunk.New(world.DefaultBlockRegistry, dimRange)

			for lx := range uint8(16) {
				wx := cx*16 + int(lx)
				for lz := range uint8(16) {
					wz := cz*16 + int(lz)
					topY := SurfaceHeight(wx, wz)

					biomeID := plainsID
					if topY < SeaLevel {
						biomeID = oceanID
					} else if topY <= SeaLevel+1 {
						biomeID = beachID
					}

					c.SetBlock(lx, minY, lz, 0, bedrockRID)
					for y := minY + 1; y <= topY; y++ {
						var rid uint32
						switch {
						case y < topY-3:
							rid = stoneRID
						case topY <= SeaLevel+1:
							rid = sandRID
						case y == topY:
							rid = grassRID
						default:
							rid = dirtRID
						}
						c.SetBlock(lx, y, lz, 0, rid)
					}

					for y := topY + 1; y <= SeaLevel; y++ {
						c.SetBlock(lx, y, lz, 0, waterRID)
					}

					// Fill biome column across vertical range.
					for y := minY; y <= maxY; y += 4 {
						c.SetBiome(lx, y, lz, biomeID)
					}
				}
			}

			// Place a 4-block stone marker pillar at world (0, topY+1..topY+4, 0).
			if cx == 0 && cz == 0 {
				originTop := SurfaceHeight(0, 0)
				for dy := int16(1); dy <= 4; dy++ {
					c.SetBlock(0, originTop+dy, 0, 0, stoneRID)
				}
			}

			c.Compact()
			pos := world.ChunkPos{int32(cx), int32(cz)}
			if err := db.StoreColumn(pos, world.Overworld, &chunk.Column{Chunk: c}); err != nil {
				return fmt.Errorf("store chunk (%d, %d): %w", cx, cz, err)
			}
		}
	}

	settings := db.Settings()
	settings.Name = opts.WorldName
	settings.Spawn = cube.Pos{0, int(SurfaceHeight(0, 0)) + 5, 0}
	settings.DefaultGameMode = world.GameModeCreative
	settings.Difficulty = world.DifficultyPeaceful
	settings.Time = 6000
	settings.TimeCycle = true
	settings.WeatherCycle = false
	db.SaveSettings(settings)

	return nil
}

func toInt16(v int) (int16, error) {
	if v < math.MinInt16 || v > math.MaxInt16 {
		return 0, fmt.Errorf("value out of int16 range: %d", v)
	}
	return int16(v), nil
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
		//nolint:gosec // Source files are explicitly walked from the caller-provided pack directory.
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
	//nolint:gosec // Output path is an explicit CLI/caller target.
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
