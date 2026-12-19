// Command worldgen generates Bedrock LevelDB worlds (.mcworld) from terrain data.
package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"github.com/rustam/world/tools/worldgen/internal/spike"
)

func main() {
	outZip := flag.String("out", "dist/worlds/spike-1c.mcworld", "output .mcworld archive path")
	worldDir := flag.String("dir", "", "optional uncompressed world directory (defaults to temporary directory)")
	worldName := flag.String("name", "World Planets (Spike 1C)", "display name written to level.dat")
	bpDir := flag.String("bp", "", "optional built Behavior Pack directory to embed into the world")
	rpDir := flag.String("rp", "", "optional built Resource Pack directory to embed into the world")
	attachPacks := flag.Bool("attach-packs", true, "write world_behavior_packs.json and world_resource_packs.json")
	flag.Parse()

	opts := spike.Options{
		WorldName:       *worldName,
		WorldDir:        *worldDir,
		OutputZip:       *outZip,
		BehaviorPackDir: *bpDir,
		ResourcePackDir: *rpDir,
		AttachPack:      *attachPacks,
	}
	if err := run(opts); err != nil {
		fmt.Fprintf(os.Stderr, "worldgen: %v\n", err)
		os.Exit(1)
	}
}

func run(opts spike.Options) error {
	if opts.WorldDir == "" {
		tmp, err := os.MkdirTemp("", "worldgen-spike-*")
		if err != nil {
			return fmt.Errorf("create temp world dir: %w", err)
		}
		defer func() { _ = os.RemoveAll(tmp) }()
		opts.WorldDir = filepath.Join(tmp, "world")
	}

	if err := spike.Generate(opts); err != nil {
		return err
	}

	if opts.OutputZip != "" {
		fmt.Printf("Generated %s\n", opts.OutputZip)
	}
	return nil
}
