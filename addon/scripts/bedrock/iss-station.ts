import {
	BlockInventoryComponent,
	BlockSignComponent,
	type Dimension,
	ItemStack,
	type Player,
	system,
	world,
} from "@minecraft/server"

const ISS_BUILT_PROP = "world:iss_built"
const ISS_MAX_BUILD_RETRIES = 20

export function isIssStationBuilt(): boolean {
	return Boolean(world.getDynamicProperty(ISS_BUILT_PROP))
}

function setBlockSafe(
	dim: Dimension,
	x: number,
	y: number,
	z: number,
	typeId: string,
): void {
	try {
		const block = dim.getBlock({ x, y, z })
		if (block) {
			block.setType(typeId)
		}
	} catch {
		// Out-of-bounds safeguard.
	}
}

function areIssChunksLoaded(dimension: Dimension): boolean {
	const probes = [
		{ x: 0, y: 63, z: 0 },
		{ x: -16, y: 65, z: 0 },
		{ x: 16, y: 65, z: 0 },
		{ x: 0, y: 63, z: -10 },
	]
	for (const pt of probes) {
		try {
			if (!dimension.getBlock(pt)) {
				return false
			}
		} catch {
			return false
		}
	}
	return true
}

export function ensureIssStationBuilt(
	dimension: Dimension,
	player?: Player,
	attempt = 0,
): void {
	if (isIssStationBuilt()) {
		return
	}

	if (!areIssChunksLoaded(dimension)) {
		if (attempt < ISS_MAX_BUILD_RETRIES) {
			system.runTimeout(() => {
				ensureIssStationBuilt(dimension, player, attempt + 1)
			}, 5)
		}
		return
	}

	// 1. Central ISS Observation Deck (y = 63) + panoramic glass dome (y = 64..69).
	for (let dx = -5; dx <= 5; dx += 1) {
		for (let dz = -5; dz <= 5; dz += 1) {
			const dist = Math.hypot(dx, dz)
			if (dist > 5.4) {
				continue
			}
			const isRim = dist >= 4.4
			const isCross = dx === 0 || dz === 0
			let floorType = "minecraft:quartz_block"
			if (isRim) {
				floorType = "minecraft:iron_block"
			} else if (isCross) {
				floorType = "minecraft:sea_lantern"
			}
			setBlockSafe(dimension, dx, 63, dz, floorType)

			// Clear interior air and build panoramic glass walls/dome ceiling.
			for (let dy = 1; dy <= 6; dy += 1) {
				const domeDist = Math.hypot(dx, dy - 1, dz)
				if (dy <= 2 && isRim && Math.abs(dx) <= 1 && dz < 0) {
					setBlockSafe(dimension, dx, 63 + dy, dz, "minecraft:air")
				} else if (domeDist >= 4.6 && domeDist <= 5.6) {
					setBlockSafe(dimension, dx, 63 + dy, dz, "minecraft:glass")
				} else if (domeDist < 4.6) {
					setBlockSafe(dimension, dx, 63 + dy, dz, "minecraft:air")
				}
			}
		}
	}

	// 2. Solar Wing Arrays extending East (+X) and West (-X).
	for (const sign of [-1, 1]) {
		for (let dist = 6; dist <= 16; dist += 1) {
			const x = sign * dist
			setBlockSafe(dimension, x, 65, 0, "minecraft:iron_block")
			if (dist >= 8) {
				for (const dz of [-2, -1, 1, 2]) {
					setBlockSafe(dimension, x, 65, dz, "minecraft:blue_stained_glass")
				}
			}
		}
		setBlockSafe(dimension, sign * 16, 66, 0, "minecraft:sea_lantern")
	}

	// 3. Docking Airlock Corridor (-Z) for rocket arrival / EVA walkout.
	for (let z = -6; z >= -10; z -= 1) {
		for (let dx = -1; dx <= 1; dx += 1) {
			setBlockSafe(dimension, dx, 63, z, "minecraft:iron_block")
			setBlockSafe(dimension, dx, 64, z, "minecraft:air")
			setBlockSafe(dimension, dx, 65, z, "minecraft:air")
		}
		setBlockSafe(dimension, -2, 64, z, "minecraft:glass")
		setBlockSafe(dimension, 2, 64, z, "minecraft:glass")
	}
	setBlockSafe(dimension, -2, 65, -10, "minecraft:sea_lantern")
	setBlockSafe(dimension, 2, 65, -10, "minecraft:sea_lantern")

	// 4. ISS Supply Chest with space gear & welcome sign.
	const chestBlock = dimension.getBlock({ x: 3, y: 64, z: 0 })
	if (chestBlock) {
		chestBlock.setType("minecraft:chest")
		const inv = chestBlock.getComponent(BlockInventoryComponent.componentId)
		if (inv instanceof BlockInventoryComponent && inv.container) {
			inv.container.setItem(0, new ItemStack("world:space_helmet", 1))
			inv.container.setItem(1, new ItemStack("world:jetpack", 1))
			inv.container.setItem(2, new ItemStack("world:oxygen_generator", 1))
			inv.container.setItem(3, new ItemStack("world:rocket_placer", 2))
			inv.container.setItem(4, new ItemStack("world:rover_placer", 1))
			inv.container.setItem(5, new ItemStack("minecraft:golden_carrot", 16))
		}
	}

	const signBlock = dimension.getBlock({ x: 0, y: 64, z: 3 })
	if (signBlock) {
		signBlock.setType("minecraft:standing_sign")
		const signComp = signBlock.getComponent(BlockSignComponent.componentId)
		if (signComp instanceof BlockSignComponent) {
			signComp.setText({
				rawtext: [
					{ text: "=== ISS ===\n" },
					{ translate: "world.planet.orbit" },
				],
			})
			signComp.setWaxed(true)
		}
	}

	world.setDynamicProperty(ISS_BUILT_PROP, true)
	if (player?.isValid) {
		player.sendMessage({ translate: "world.msg.iss_welcome" })
	}
}
