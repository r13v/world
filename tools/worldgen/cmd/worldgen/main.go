// Command worldgen generates Bedrock LevelDB worlds (.mcworld) from terrain data.
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/rustam/world/tools/worldgen/internal/config"
	"github.com/rustam/world/tools/worldgen/internal/dem"
	"github.com/rustam/world/tools/worldgen/internal/polygon"
	"github.com/rustam/world/tools/worldgen/internal/spike"
)

func main() {
	mode := flag.String("mode", "earth", "generation mode: earth | spike | patch-planets | patch-map | export-mcworld")
	configPath := flag.String("config", "config/planets.json", "path to shared planets.json")
	landmarksPath := flag.String("landmarks", "config/landmarks.json", "path to shared landmarks.json")
	citiesPath := flag.String("cities", "", "optional path to additional cities.json")
	planetsCSV := flag.String("planets", "saturn,europa", "comma-separated planet IDs for patch-planets mode")
	mapStructPath := flag.String("map-structure", "", "optional output path for earth_atlas_drop.mcstructure")
	demCache := flag.String("dem-cache", "data/raw/terrarium", "local cache directory for AWS Terrarium DEM tiles")
	demZoom := flag.Int("dem-zoom", 3, "Terrarium tile zoom level (0..15; 3 covers global 2048px)")
	outZip := flag.String("out", "dist/worlds/earth-moon-mars.mcworld", "output .mcworld archive path")
	previewPNG := flag.String("preview", "", "optional top-down terrain preview PNG path")
	earthTexPNG := flag.String("earth-texture", "", "optional 512x256 equirectangular Earth texture PNG path for Orbit sphere")
	worldDir := flag.String("dir", "", "optional uncompressed world directory (defaults to temporary directory)")
	worldName := flag.String("name", "", "display name written to level.dat")
	bpDir := flag.String("bp", "", "optional built Behavior Pack directory to embed into the world")
	rpDir := flag.String("rp", "", "optional built Resource Pack directory to embed into the world")
	attachPacks := flag.Bool("attach-packs", true, "write world_behavior_packs.json and world_resource_packs.json")
	flag.Parse()

	if err := run(*mode, *configPath, *landmarksPath, *citiesPath, *planetsCSV, *mapStructPath, *demCache, *demZoom, *worldName, *worldDir, *outZip, *previewPNG, *earthTexPNG, *bpDir, *rpDir, *attachPacks); err != nil {
		fmt.Fprintf(os.Stderr, "worldgen: %v\n", err)
		os.Exit(1)
	}
}

func run(
	mode, configPath, landmarksPath, citiesPath, planetsCSV, mapStructPath, demCache string,
	demZoom int,
	worldName, worldDir, outZip, previewPNG, earthTexPNG, bpDir, rpDir string,
	attachPacks bool,
) error {
	if mode == "patch-map" {
		var landmarks []config.LandmarkDefinition
		if landmarksPath != "" {
			loaded, err := config.LoadLandmarks(landmarksPath)
			if err != nil {
				return err
			}
			landmarks = loaded
		}
		if err := polygon.PatchEarthAtlas(worldDir, earthTexPNG, mapStructPath, landmarks); err != nil {
			return err
		}
		fmt.Printf("Patched Earth Atlas map_%d\n", polygon.EarthAtlasMapID)
		return nil
	}

	if mode == "export-mcworld" {
		if err := polygon.ExportShareableMCWorld(worldDir, outZip); err != nil {
			return err
		}
		fmt.Printf("Exported shareable %s\n", outZip)
		return nil
	}

	if mode == "patch-planets" {
		cfg, err := config.Load(configPath)
		if err != nil {
			return err
		}
		var landmarks []config.LandmarkDefinition
		if landmarksPath != "" {
			loaded, err := config.LoadLandmarks(landmarksPath)
			if err != nil {
				return err
			}
			landmarks = loaded
		}
		err = polygon.PatchPlanets(polygon.PatchOptions{
			WorldDir:         worldDir,
			Config:           cfg,
			PlanetIDs:        strings.Split(planetsCSV, ","),
			EarthTexturePNG:  earthTexPNG,
			Landmarks:        landmarks,
			MapStructurePath: mapStructPath,
			BehaviorPackDir:  bpDir,
			ResourcePackDir:  rpDir,
		})
		if err != nil {
			return err
		}
		fmt.Printf("Patched planets [%s] into %s\n", planetsCSV, worldDir)
		return nil
	}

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
	case "earth", "polygon":
		cfg, err := config.Load(configPath)
		if err != nil {
			return err
		}
		earth, err := cfg.PlanetByID("earth")
		if err != nil {
			return err
		}
		var landmarks []config.LandmarkDefinition
		if landmarksPath != "" {
			landmarks, err = config.LoadLandmarks(landmarksPath)
			if err != nil {
				return err
			}
		}
		if citiesPath != "" {
			extraCities, err := config.LoadLandmarks(citiesPath)
			if err != nil {
				return err
			}
			landmarks = append(landmarks, extraCities...)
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
			EarthTexturePNG: earthTexPNG,
			BehaviorPackDir: bpDir,
			ResourcePackDir: rpDir,
			Config:          cfg,
			Landmarks:       landmarks,
			EarthDEM:        sampler,
		})
		if err != nil {
			return err
		}
	default:
		return fmt.Errorf("unknown mode %q (expected earth, spike, or patch-planets)", mode)
	}

	if outZip != "" {
		fmt.Printf("Generated %s\n", outZip)
	}
	if previewPNG != "" {
		fmt.Printf("Generated preview %s\n", previewPNG)
	}
	if earthTexPNG != "" {
		fmt.Printf("Exported real Earth orbit texture %s\n", earthTexPNG)
	}
	return nil
}
