package polygon

import (
	"sync"

	"github.com/df-mc/dragonfly/server/block"
	"github.com/df-mc/dragonfly/server/block/customblock"
	"github.com/df-mc/dragonfly/server/block/model"
	"github.com/df-mc/dragonfly/server/world"
)

const (
	// LunarTitaniumOreID is the custom block ID for titanium ore veins on the Moon.
	LunarTitaniumOreID = "world:lunar_titanium_ore"
	// MarsCrimsonOreID is the custom block ID for crimson crystal ore veins on Mars.
	MarsCrimsonOreID = "world:mars_crimson_ore"
	// VenusSulfurOreID is the custom block ID for sulfur ore veins on Venus.
	VenusSulfurOreID = "world:venus_sulfur_ore"
)

type customOreBlock struct {
	id   string
	hash uint64
}

func (b customOreBlock) EncodeBlock() (string, map[string]any) {
	return b.id, nil
}

func (b customOreBlock) Hash() (uint64, uint64) {
	return b.hash, 0
}

func (customOreBlock) Model() world.BlockModel {
	return model.Solid{}
}

func (customOreBlock) Properties() customblock.Properties {
	return customblock.Properties{}
}

var (
	registerOresOnce   sync.Once
	lunarTitaniumBlock customOreBlock
	marsCrimsonBlock   customOreBlock
	venusSulfurBlock   customOreBlock
)

func ensureCustomBlocksRegistered() {
	registerOresOnce.Do(func() {
		lunarTitaniumBlock = customOreBlock{id: LunarTitaniumOreID, hash: block.NextHash()}
		marsCrimsonBlock = customOreBlock{id: MarsCrimsonOreID, hash: block.NextHash()}
		venusSulfurBlock = customOreBlock{id: VenusSulfurOreID, hash: block.NextHash()}

		world.RegisterBlock(lunarTitaniumBlock)
		world.RegisterBlock(marsCrimsonBlock)
		world.RegisterBlock(venusSulfurBlock)
		world.DefaultBlockRegistry.Finalize()
	})
}

// isOreVein returns true for deterministic 3D ore clusters inside subsurface rock.
func isOreVein(wx, y, wz, seed int) bool {
	// 2x2x2 cluster cell hash so ores spawn in natural pockets rather than isolated dots.
	cx := wx >> 1
	cy := y >> 1
	cz := wz >> 1
	h := cx*73856093 ^ cy*19349663 ^ cz*83492791 ^ seed*2654435761
	h ^= h >> 13
	h *= 1274126177
	h ^= h >> 16
	return (h & 31) == 0
}
