// Command worldgen generates Bedrock LevelDB worlds (.mcworld) from terrain data.
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"github.com/rustam/world/tools/worldgen/internal/config"
	"github.com/rustam/world/tools/worldgen/internal/dem"
	"github.com/rustam/world/tools/worldgen/internal/polygon"
	"github.com/rustam/world/tools/worldgen/internal/spike"
)

func main() {
	mode := flag.String("mode", "polygon", "generation mode: polygon | spike")
	configPath := flag.String("config", "config/planets.json", "path to shared planets.json")
	demCache := flag.String("dem-cache", "data/raw/terrarium", "local cache directory for AWS Terrarium DEM tiles")
	demZoom := flag.Int("dem-zoom", 9, "Terrarium tile zoom level (0..15)")
	outZip := flag.String("out", "dist/worlds/polygon-japan-moon.mcworld", "output .mcworld archive path")
	previewPNG := flag.String("preview", "", "optional top-down terrain preview PNG path")
	worldDir := flag.String("dir", "", "optional uncompressed world directory (defaults to temporary directory)")
	worldName := flag.String("name", "", "display name written to level.dat")
	bpDir := flag.String("bp", "", "optional built Behavior Pack directory to embed into the world")
	rpDir := flag.String("rp", "", "optional built Resource Pack directory to embed into the world")
	attachPacks := flag.Bool("attach-packs", true, "write world_behavior_packs.json and world_resource_packs.json")
	flag.Parse()

	if err := run(*mode, *configPath, *demCache, *demZoom, *worldName, *worldDir, *outZip, *previewPNG, *bpDir, *rpDir, *attachPacks); err != nil {
		fmt.Fprintf(os.Stderr, "worldgen: %v\n", err)
		os.Exit(1)
	}
}

func run(
	mode, configPath, demCache string,
	demZoom int,
	worldName, worldDir, outZip, previewPNG, bpDir, rpDir string,
	attachPacks bool,
) error {
	targetDir := worldDir
	if targetDir == "" {
		tmp, err := os.MkdirTemp("", "worldgen-*")
		if err != nil {
			return fmt.Errorf("create temp world dir: %w", err)
		}
		defer func() { _ = os.RemoveAll(tmp) }()
		targetDir = filepath.Join(tmp, "world")
	}

	switch mode {
	case "spike":
		err := spike.Generate(spike.Options{
			WorldName:       worldName,
			WorldDir:        targetDir,
			OutputZip:       outZip,
			BehaviorPackDir: bpDir,
			ResourcePackDir: rpDir,
			AttachPack:      attachPacks,
		})
		if err != nil {
			return err
		}
	case "polygon":
		cfg, err := config.Load(configPath)
		if err != nil {
			return err
		}
		earth, err := cfg.PlanetByID("earth")
		if err != nil {
			return err
		}
		sampler, err := dem.NewTerrariumSampler(
			context.Background(),
			demZoom,
			demCache,
			earth.GeoBounds.MinLat,
			earth.GeoBounds.MaxLat,
			earth.GeoBounds.MinLon,
			earth.GeoBounds.MaxLon,
		)
		if err != nil {
			return fmt.Errorf("load terrarium DEM: %w", err)
		}
		err = polygon.Generate(polygon.Options{
			WorldName:       worldName,
			WorldDir:        targetDir,
			OutputZip:       outZip,
			PreviewPNG:      previewPNG,
			BehaviorPackDir: bpDir,
			ResourcePackDir: rpDir,
			Config:          cfg,
			EarthDEM:        sampler,
		})
		if err != nil {
			return err
		}
	default:
		return fmt.Errorf("unknown mode %q (expected polygon or spike)", mode)
	}

	if outZip != "" {
		fmt.Printf("Generated %s\n", outZip)
	}
	if previewPNG != "" {
		fmt.Printf("Generated preview %s\n", previewPNG)
	}
	return nil
}
