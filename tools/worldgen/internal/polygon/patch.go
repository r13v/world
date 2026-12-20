package polygon

import (
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/df-mc/dragonfly/server/world"
	"github.com/df-mc/dragonfly/server/world/chunk"
	"github.com/df-mc/goleveldb/leveldb"
	"github.com/df-mc/goleveldb/leveldb/opt"

	"github.com/rustam/world/tools/worldgen/internal/config"
)

const (
	bedrockChunkVersion   uint8  = 42
	bedrockKeySubChunk    byte   = '/'
	bedrockKeyVersion     byte   = ','
	bedrockKey3DData      byte   = '+'
	bedrockKeyFinalise    byte   = '6'
	bedrockFinalPopulated uint32 = 2
)

type columnStore interface {
	StoreColumn(pos world.ChunkPos, dim world.Dimension, col *chunk.Column) error
}

// rawLevelDBStore writes Bedrock chunks directly into an existing LevelDB db/ directory
// without opening, parsing, or rewriting level.dat / levelname.txt.
type rawLevelDBStore struct {
	ldb *leveldb.DB
}

func (s *rawLevelDBStore) StoreColumn(pos world.ChunkPos, dim world.Dimension, col *chunk.Column) error {
	dimID, ok := world.DimensionID(dim)
	if !ok || dimID == 0 {
		return fmt.Errorf("rawLevelDBStore only writes custom dimensions (dim=%v)", dim)
	}
	dimID32, err := toInt32(dimID)
	if err != nil {
		return err
	}

	prefix := make([]byte, 12)
	binary.LittleEndian.PutUint32(prefix[0:4], uint32(pos[0]))   //nolint:gosec // Bedrock chunk key encodes signed int32 bit pattern.
	binary.LittleEndian.PutUint32(prefix[4:8], uint32(pos[1]))   //nolint:gosec // Bedrock chunk key encodes signed int32 bit pattern.
	binary.LittleEndian.PutUint32(prefix[8:12], uint32(dimID32)) //nolint:gosec // dimID32 is validated >= 1000.

	makeKey := func(tag ...byte) []byte {
		out := make([]byte, len(prefix)+len(tag))
		copy(out, prefix)
		copy(out[len(prefix):], tag)
		return out
	}

	data := chunk.Encode(col.Chunk, chunk.DiskEncoding)
	batch := leveldb.MakeBatch(4 + len(data.SubChunks))

	batch.Put(makeKey(bedrockKeyVersion), []byte{bedrockChunkVersion})

	biomesPayload := make([]byte, 512+len(data.Biomes))
	copy(biomesPayload[512:], data.Biomes)
	batch.Put(makeKey(bedrockKey3DData), biomesPayload)

	r := col.Chunk.Range()
	minSub := r[0] >> 4
	for i, sub := range data.SubChunks {
		batch.Put(makeKey(bedrockKeySubChunk, byte(i+minSub)), sub) //nolint:gosec // Bedrock subchunk index is signed int8 (-4..19) encoded as raw byte.
	}

	finBuf := make([]byte, 4)
	binary.LittleEndian.PutUint32(finBuf, bedrockFinalPopulated)
	batch.Put(makeKey(bedrockKeyFinalise), finBuf)

	return s.ldb.Write(batch, nil)
}

// PatchOptions configures incremental planet patching into an existing Bedrock world directory.
type PatchOptions struct {
	WorldDir         string
	Config           *config.PlanetsConfig
	PlanetIDs        []string
	EarthTexturePNG  string
	Landmarks        []config.LandmarkDefinition
	MapStructurePath string
	BehaviorPackDir  string
	ResourcePackDir  string
}

type planetJob struct {
	def *config.PlanetDefinition
	dim world.Dimension
}

// PatchPlanets adds or regenerates specific custom planet dimensions (e.g. saturn, europa)
// directly inside an existing Bedrock LevelDB world without touching level.dat or existing dimensions.
func PatchPlanets(opts PatchOptions) (retErr error) {
	if opts.WorldDir == "" {
		return errors.New("world directory is required for patch-planets")
	}
	if opts.Config == nil {
		return errors.New("planets config is required for patch-planets")
	}
	if len(opts.PlanetIDs) == 0 {
		return errors.New("at least one planet ID is required for patch-planets")
	}

	if _, err := os.Stat(filepath.Join(opts.WorldDir, "level.dat")); err != nil {
		return fmt.Errorf("existing Bedrock world missing level.dat in %s: %w", opts.WorldDir, err)
	}
	dbDir := filepath.Join(opts.WorldDir, "db")

	ensureCustomBlocksRegistered()

	seen := make(map[string]struct{}, len(opts.PlanetIDs))
	jobs := make([]planetJob, 0, len(opts.PlanetIDs))
	for _, rawID := range opts.PlanetIDs {
		id := strings.TrimSpace(strings.ToLower(rawID))
		if id == "" {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		if id == "earth" {
			return errors.New("patch-planets only patches custom planet dimensions, not earth")
		}
		def, err := opts.Config.PlanetByID(id)
		if err != nil {
			return err
		}
		dim, err := registerPlanetDimensionByID(def)
		if err != nil {
			return err
		}
		jobs = append(jobs, planetJob{def: def, dim: dim})
	}
	if len(jobs) == 0 {
		return errors.New("no valid planet IDs specified")
	}

	ldb, err := leveldb.OpenFile(dbDir, &opt.Options{ErrorIfMissing: true})
	if err != nil {
		return fmt.Errorf("open existing world leveldb %s: %w", dbDir, err)
	}
	defer func() {
		if cerr := ldb.Close(); cerr != nil && retErr == nil {
			retErr = fmt.Errorf("close leveldb: %w", cerr)
		}
	}()

	if err := writePatchedPlanetsToDB(&rawLevelDBStore{ldb: ldb}, jobs); err != nil {
		return err
	}

	if err := writeCustomDimensionTablesDB(ldb, opts.Config); err != nil {
		return err
	}

	if opts.EarthTexturePNG != "" {
		if err := WriteEarthAtlasMap(ldb, opts.EarthTexturePNG, opts.Landmarks); err != nil {
			return err
		}
	}
	if opts.MapStructurePath != "" {
		if err := WriteEarthAtlasStructure(opts.MapStructurePath); err != nil {
			return err
		}
	}

	if opts.BehaviorPackDir != "" {
		if err := replacePackDir(opts.BehaviorPackDir, filepath.Join(opts.WorldDir, "behavior_packs", "world_bp")); err != nil {
			return fmt.Errorf("sync behavior pack: %w", err)
		}
	}
	if opts.ResourcePackDir != "" {
		if err := replacePackDir(opts.ResourcePackDir, filepath.Join(opts.WorldDir, "resource_packs", "world_rp")); err != nil {
			return fmt.Errorf("sync resource pack: %w", err)
		}
	}
	if opts.BehaviorPackDir != "" || opts.ResourcePackDir != "" {
		if err := writePackRefs(opts.WorldDir); err != nil {
			return fmt.Errorf("update pack refs: %w", err)
		}
	}
	return nil
}

func replacePackDir(srcDir, dstDir string) error {
	info, err := os.Stat(srcDir)
	if err != nil {
		return fmt.Errorf("stat source pack %s: %w", srcDir, err)
	}
	if !info.IsDir() {
		return fmt.Errorf("source pack %s is not a directory", srcDir)
	}
	cleanSrc, err := filepath.Abs(srcDir)
	if err != nil {
		return err
	}
	cleanDst, err := filepath.Abs(dstDir)
	if err != nil {
		return err
	}
	if cleanSrc == cleanDst {
		return fmt.Errorf("source and destination pack paths are identical: %s", cleanSrc)
	}
	if err := os.RemoveAll(cleanDst); err != nil {
		return fmt.Errorf("clean destination pack %s: %w", cleanDst, err)
	}
	return copyDir(cleanSrc, cleanDst)
}

func registerPlanetDimensionByID(p *config.PlanetDefinition) (world.Dimension, error) {
	switch p.ID {
	case "moon", "saturn", "europa":
		return registerPlanetDimension(p, false, false)
	case "mars", "venus":
		return registerPlanetDimension(p, true, false)
	case "jupiter":
		return registerPlanetDimension(p, false, true)
	default:
		return nil, fmt.Errorf("unsupported custom planet generator %q", p.ID)
	}
}

func writePatchedPlanetsToDB(store columnStore, jobs []planetJob) error {
	blocks := newBlockPalette()
	biomes, err := newBiomePalette()
	if err != nil {
		return err
	}

	for _, job := range jobs {
		switch job.def.ID {
		case "moon":
			err = generateMoon(store, job.dim, job.def, blocks, biomes)
		case "mars":
			err = generateMars(store, job.dim, job.def, blocks, biomes)
		case "venus":
			err = generateVenus(store, job.dim, job.def, blocks, biomes)
		case "jupiter":
			err = generateJupiter(store, job.dim, job.def, blocks, biomes)
		case "saturn":
			err = generateSaturn(store, job.dim, job.def, blocks, biomes)
		case "europa":
			err = generateEuropa(store, job.dim, job.def, blocks, biomes)
		default:
			return fmt.Errorf("unsupported planet %q", job.def.ID)
		}
		if err != nil {
			return err
		}
	}
	return nil
}
