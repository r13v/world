package polygon

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"image/png"
	"math"
	"os"
	"path/filepath"

	"github.com/df-mc/goleveldb/leveldb"
	"github.com/sandertv/gophertunnel/minecraft/nbt"

	"github.com/rustam/world/tools/worldgen/internal/config"
)

// EarthAtlasMapID is the fixed Bedrock map_uuid written to LevelDB as map_9001001.
const EarthAtlasMapID int64 = 9001001

const (
	mapWidth  = 128
	mapHeight = 128
)

// RenderEarthAtlasRGBA creates a 128x128 RGBA Bedrock map canvas (65536 bytes) from
// an equirectangular planet_earth.png texture with a gold border and red/gold city dots.
func RenderEarthAtlasRGBA(earthTexPath string, landmarks []config.LandmarkDefinition) ([mapWidth * mapHeight * 4]uint8, error) {
	var colors [mapWidth * mapHeight * 4]uint8

	// Fill deep ocean background + classic parchment/gold map frame.
	for y := range mapHeight {
		for x := range mapWidth {
			idx := (y*mapWidth + x) * 4
			isOuterBorder := x == 0 || x == mapWidth-1 || y == 0 || y == mapHeight-1
			isInnerBorder := x == 1 || x == mapWidth-2 || y == 1 || y == mapHeight-2
			switch {
			case isOuterBorder:
				colors[idx], colors[idx+1], colors[idx+2], colors[idx+3] = 152, 114, 52, 255
			case isInnerBorder:
				colors[idx], colors[idx+1], colors[idx+2], colors[idx+3] = 228, 192, 92, 255
			default:
				colors[idx], colors[idx+1], colors[idx+2], colors[idx+3] = 16, 44, 92, 255
			}
		}
	}

	// Draw equirectangular Earth texture centered vertically (y = 32..95, x = 2..125) to keep ~2:1 aspect ratio.
	if earthTexPath != "" {
		//nolint:gosec // earthTexPath is an explicit local asset path.
		f, err := os.Open(earthTexPath)
		if err != nil {
			return colors, fmt.Errorf("open earth texture %s: %w", earthTexPath, err)
		}
		defer func() { _ = f.Close() }()

		img, err := png.Decode(f)
		if err != nil {
			return colors, fmt.Errorf("decode earth texture %s: %w", earthTexPath, err)
		}
		bounds := img.Bounds()
		srcW := bounds.Dx()
		srcH := bounds.Dy()

		const mapX0, mapX1 = 2, 126
		const mapY0, mapY1 = 33, 95
		dstW := mapX1 - mapX0
		dstH := mapY1 - mapY0

		for dy := range dstH {
			sy := bounds.Min.Y + (dy*srcH)/dstH
			for dx := range dstW {
				sx := bounds.Min.X + (dx*srcW)/dstW
				r16, g16, b16, _ := img.At(sx, sy).RGBA()
				idx := ((mapY0+dy)*mapWidth + (mapX0 + dx)) * 4
				colors[idx] = uint8(r16 >> 8)   //nolint:gosec // 16-bit color channel right-shifted to 8-bit.
				colors[idx+1] = uint8(g16 >> 8) //nolint:gosec // 16-bit color channel right-shifted to 8-bit.
				colors[idx+2] = uint8(b16 >> 8) //nolint:gosec // 16-bit color channel right-shifted to 8-bit.
				colors[idx+3] = 255
			}
		}

		// Subtle horizontal frame lines framing the Earth strip.
		for x := mapX0; x < mapX1; x++ {
			for _, borderY := range []int{mapY0 - 1, mapY1} {
				idx := (borderY*mapWidth + x) * 4
				colors[idx], colors[idx+1], colors[idx+2], colors[idx+3] = 214, 178, 86, 255
			}
		}

		// Stamp bright red/gold dots for featured Earth cities & landmarks.
		for _, lm := range landmarks {
			if lm.PlanetID != "earth" {
				continue
			}
			u := (lm.Lon + 180.0) / 360.0
			v := (90.0 - lm.Lat) / 180.0
			px := mapX0 + int(math.Round(u*float64(dstW-1)))
			py := mapY0 + int(math.Round(v*float64(dstH-1)))
			if px < mapX0 || px >= mapX1 || py < mapY0 || py >= mapY1 {
				continue
			}
			idx := (py*mapWidth + px) * 4
			if lm.ID == "moscow" || lm.ID == "izhevsk" || lm.ID == "paris" || lm.ID == "newyork" || lm.ID == "tokyo" {
				// Highlight flagship cities with bright gold-red dot.
				colors[idx], colors[idx+1], colors[idx+2], colors[idx+3] = 255, 64, 48, 255
				if px+1 < mapX1 {
					idx2 := (py*mapWidth + px + 1) * 4
					colors[idx2], colors[idx2+1], colors[idx2+2], colors[idx2+3] = 255, 224, 64, 255
				}
			} else {
				colors[idx], colors[idx+1], colors[idx+2], colors[idx+3] = 255, 196, 56, 255
			}
		}
	}

	// Draw a crisp golden compass star + "N" arrow in the top ocean banner.
	drawPixel := func(x, y int, r, g, b uint8) {
		if x <= 1 || x >= mapWidth-2 || y <= 1 || y >= mapHeight-2 {
			return
		}
		idx := (y*mapWidth + x) * 4
		colors[idx], colors[idx+1], colors[idx+2], colors[idx+3] = r, g, b, 255
	}
	// Compass rose at (64, 16)
	for d := -7; d <= 7; d++ {
		drawPixel(64+d, 16, 238, 206, 110)
		drawPixel(64, 16+d, 238, 206, 110)
	}
	for d := -4; d <= 4; d++ {
		drawPixel(64+d, 16+d, 190, 152, 74)
		drawPixel(64+d, 16-d, 190, 152, 74)
	}
	drawPixel(64, 8, 255, 82, 64)
	drawPixel(63, 9, 255, 82, 64)
	drawPixel(65, 9, 255, 82, 64)

	// Simple "EARTH" pixel banner in the bottom ocean bar (y = 107..113).
	banner := []string{
		"###..###..###..###.#.#",
		"#....#.#..#.#...#..#.#",
		"###..###..##....#..###",
		"#....#.#..#.#...#..#.#",
		"###..#.#..#.#...#..#.#",
	}
	startX := (mapWidth - len(banner[0])*2) / 2
	for row, line := range banner {
		for col, ch := range line {
			if ch != '#' {
				continue
			}
			for dy := range 2 {
				for dx := range 2 {
					drawPixel(startX+col*2+dx, 106+row*2+dy, 236, 210, 134)
				}
			}
		}
	}

	return colors, nil
}

// WriteEarthAtlasMap writes map_9001001 directly into Bedrock LevelDB as a locked, fully explored filled_map.
func WriteEarthAtlasMap(ldb *leveldb.DB, earthTexPath string, landmarks []config.LandmarkDefinition) error {
	colors, err := RenderEarthAtlasRGBA(earthTexPath, landmarks)
	if err != nil {
		return err
	}

	payload := map[string]any{
		// Pass fixed-size [65536]uint8 (not slice) so gophertunnel/nbt encodes TAG_Byte_Array,
		// matching Bedrock's MapItemSavedData schema; a slice encodes TAG_List<Byte> and crashes Bedrock.
		"colors":            colors,
		"decorations":       []any{},
		"dimension":         uint8(0),
		"fullyExplored":     uint8(1),
		"height":            int16(mapHeight),
		"mapId":             EarthAtlasMapID,
		"mapLocked":         uint8(1),
		"parentMapId":       int64(-1),
		"scale":             uint8(4),
		"unlimitedTracking": uint8(0),
		"width":             int16(mapWidth),
		"xCenter":           int32(0),
		"zCenter":           int32(0),
	}

	raw, err := nbt.MarshalEncoding(payload, nbt.LittleEndian)
	if err != nil {
		return fmt.Errorf("marshal earth atlas map NBT: %w", err)
	}
	key := fmt.Sprintf("map_%d", EarthAtlasMapID)
	if err := ldb.Put([]byte(key), raw, nil); err != nil {
		return fmt.Errorf("put %s into leveldb: %w", key, err)
	}
	return nil
}

// WriteEarthAtlasStructure writes a 1x1x1 entity-only Bedrock .mcstructure file that drops
// a real minecraft:filled_map linked to EarthAtlasMapID (map_9001001).
func WriteEarthAtlasStructure(targetPath string) error {
	if err := os.MkdirAll(filepath.Dir(targetPath), 0o750); err != nil {
		return fmt.Errorf("create structure dir: %w", err)
	}

	itemEntity := map[string]any{
		"Age":            int16(0),
		"Health":         int16(5),
		"Invulnerable":   uint8(0),
		"OnGround":       uint8(1),
		"OwnerID":        int64(-1),
		"PortalCooldown": int32(0),
		"Pos":            []float32{0.5, 0.2, 0.5},
		"Motion":         []float32{0, 0, 0},
		"Rotation":       []float32{0, 0},
		"UniqueID":       int64(-9001001),
		"identifier":     "minecraft:item",
		"Item": map[string]any{
			"Count":       uint8(1),
			"Damage":      int16(0),
			"Name":        "minecraft:filled_map",
			"WasPickedUp": uint8(0),
			"tag": map[string]any{
				"map_uuid":       EarthAtlasMapID,
				"map_name_index": int32(1),
				"display": map[string]any{
					"Name": "§bКарта Земли",
				},
			},
		},
	}

	structureNBT := map[string]any{
		"format_version":         int32(1),
		"size":                   []int32{1, 1, 1},
		"structure_world_origin": []int32{0, 0, 0},
		"structure": map[string]any{
			"block_indices": [][]int32{{-1}, {-1}},
			"entities":      []any{itemEntity},
			"palette": map[string]any{
				"default": map[string]any{
					"block_palette":       []any{},
					"block_position_data": map[string]any{},
				},
			},
		},
	}

	raw, err := nbt.MarshalEncoding(structureNBT, nbt.LittleEndian)
	if err != nil {
		return fmt.Errorf("marshal earth atlas mcstructure: %w", err)
	}
	if err := os.WriteFile(targetPath, raw, 0o600); err != nil {
		return fmt.Errorf("write %s: %w", targetPath, err)
	}
	return nil
}

func patchEarthAtlasInDB(dbDir, earthTexPath string, landmarks []config.LandmarkDefinition) (retErr error) {
	ldb, err := leveldb.OpenFile(dbDir, nil)
	if err != nil {
		return fmt.Errorf("open leveldb for earth atlas: %w", err)
	}
	defer func() {
		if cerr := ldb.Close(); cerr != nil && retErr == nil {
			retErr = fmt.Errorf("close leveldb: %w", cerr)
		}
	}()
	return WriteEarthAtlasMap(ldb, earthTexPath, landmarks)
}

// PatchEarthAtlas writes map_9001001 into an existing Bedrock world's db/ and optionally writes the .mcstructure file.
func PatchEarthAtlas(worldDir, earthTexPath, mapStructurePath string, landmarks []config.LandmarkDefinition) error {
	if mapStructurePath != "" {
		if err := WriteEarthAtlasStructure(mapStructurePath); err != nil {
			return err
		}
	}
	if worldDir != "" {
		if _, err := os.Stat(filepath.Join(worldDir, "level.dat")); err != nil {
			return fmt.Errorf("existing Bedrock world missing level.dat in %s: %w", worldDir, err)
		}
		if err := patchEarthAtlasInDB(filepath.Join(worldDir, "db"), earthTexPath, landmarks); err != nil {
			return err
		}
	}
	return nil
}

// ExportShareableMCWorld copies worldDir to a temp directory, removes ~local_player so friends start fresh,
// and packs a self-contained .mcworld archive.
func ExportShareableMCWorld(worldDir, outZip string) error {
	if _, err := os.Stat(filepath.Join(worldDir, "level.dat")); err != nil {
		return fmt.Errorf("world missing level.dat in %s: %w", worldDir, err)
	}
	tmp, err := os.MkdirTemp("", "world-export-*")
	if err != nil {
		return fmt.Errorf("create export temp dir: %w", err)
	}
	defer func() { _ = os.RemoveAll(tmp) }()

	stageDir := filepath.Join(tmp, "world")
	if err := copyDir(worldDir, stageDir); err != nil {
		return fmt.Errorf("stage world copy: %w", err)
	}
	_ = os.Remove(filepath.Join(stageDir, "db", "LOCK"))

	// Strip host's personal ~local_player so anyone importing this .mcworld starts fresh at spawn.
	ldb, err := leveldb.OpenFile(filepath.Join(stageDir, "db"), nil)
	if err != nil {
		return fmt.Errorf("open staged leveldb: %w", err)
	}
	if err := ldb.Delete([]byte("~local_player"), nil); err != nil {
		_ = ldb.Close()
		return fmt.Errorf("delete ~local_player: %w", err)
	}
	if err := ldb.Close(); err != nil {
		return fmt.Errorf("close staged leveldb: %w", err)
	}

	// Require joining multiplayer clients to download the bundled Resource Pack so 3D models and RU/EN text load.
	if err := setLevelDatTexturePacksRequired(filepath.Join(stageDir, "level.dat")); err != nil {
		return err
	}

	return packMCWorld(stageDir, outZip)
}

func setLevelDatTexturePacksRequired(levelDatPath string) error {
	//nolint:gosec // levelDatPath is staged inside ExportShareableMCWorld.
	raw, err := os.ReadFile(levelDatPath)
	if err != nil {
		return fmt.Errorf("read staged level.dat: %w", err)
	}
	const key = "texturePacksRequired"
	needle := make([]byte, 1+2+len(key))
	needle[0] = 1 // NBT TAG_Byte
	binary.LittleEndian.PutUint16(needle[1:3], uint16(len(key)))
	copy(needle[3:], key)
	idx := bytes.Index(raw, needle)
	if idx < 0 || idx+len(needle) >= len(raw) {
		return fmt.Errorf("level.dat missing %s TAG_Byte", key)
	}
	raw[idx+len(needle)] = 1
	//nolint:gosec // levelDatPath is staged inside ExportShareableMCWorld.
	if err := os.WriteFile(levelDatPath, raw, 0o600); err != nil {
		return fmt.Errorf("write staged level.dat: %w", err)
	}
	return nil
}
