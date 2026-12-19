import {
	BlockInventoryComponent,
	type Dimension,
	ItemStack,
	type Player,
	system,
	world,
} from "@minecraft/server"
import {
	type ExclusionZone2D,
	isSafeMeteoriteSpot,
	METEORITE_SAFE_RADIUS,
} from "../core/gameplay.ts"
import type { PlanetRegistry } from "../core/planet-registry.ts"
import { getOxygenExclusions } from "./oxygen-bases.ts"

const METEOR_ALLOWED_PLANETS = new Set([
	"earth",
	"moon",
	"mars",
	"venus",
	"europa",
])
const COMPASS_DIRS = ["E", "SE", "S", "SW", "W", "NW", "N", "NE"] as const

function directionCode(dx: number, dz: number): string {
	const angle = Math.atan2(dz, dx)
	const octant = ((Math.round(angle / (Math.PI / 4)) % 8) + 8) % 8
	return COMPASS_DIRS[octant] ?? "N"
}

function stockMeteoriteChest(
	dim: Dimension,
	x: number,
	y: number,
	z: number,
): void {
	let block = null
	try {
		block = dim.getBlock({ x, y, z })
	} catch {
		return
	}
	if (!block) {
		return
	}
	block.setType("minecraft:chest")
	const inv = block.getComponent(BlockInventoryComponent.componentId)
	if (!(inv instanceof BlockInventoryComponent) || !inv.container) {
		return
	}

	const loot: ItemStack[] = [
		new ItemStack("world:titanium_ingot", 3 + Math.floor(Math.random() * 4)),
		new ItemStack("world:mars_crystal", 2 + Math.floor(Math.random() * 3)),
		new ItemStack("world:sulfur_crystal", 2 + Math.floor(Math.random() * 3)),
		new ItemStack("minecraft:emerald", 3 + Math.floor(Math.random() * 5)),
		new ItemStack("minecraft:golden_apple", 2),
		new ItemStack("minecraft:firework_rocket", 8),
	]
	const bonusRoll = Math.random()
	if (bonusRoll < 0.35) {
		loot.push(new ItemStack("world:oxygen_generator", 1))
	} else if (bonusRoll < 0.7) {
		loot.push(new ItemStack("world:rover_placer", 1))
	} else {
		loot.push(new ItemStack("world:dog_whistle", 1))
	}

	for (let i = 0; i < loot.length; i += 1) {
		const item = loot[i]
		if (item) {
			inv.container.setItem(i, item)
		}
	}
}

function buildSafeCrater(
	dim: Dimension,
	cx: number,
	cy: number,
	cz: number,
): boolean {
	try {
		if (!dim.getBlock({ x: cx, y: cy, z: cz })) {
			return false
		}
	} catch {
		return false
	}

	for (let dx = -2; dx <= 2; dx += 1) {
		for (let dz = -2; dz <= 2; dz += 1) {
			const dist = Math.hypot(dx, dz)
			if (dist > 2.4) {
				continue
			}
			try {
				const base = dim.getBlock({ x: cx + dx, y: cy, z: cz + dz })
				if (base && base.typeId !== "minecraft:bedrock") {
					base.setType(
						dist <= 1.2 ? "minecraft:magma" : "minecraft:crying_obsidian",
					)
				}
				const above = dim.getBlock({ x: cx + dx, y: cy + 1, z: cz + dz })
				if (above && !above.isAir && above.typeId !== "minecraft:bedrock") {
					above.setType("minecraft:air")
				}
			} catch {
				// Skip chunk edge cell.
			}
		}
	}
	stockMeteoriteChest(dim, cx, cy + 1, cz)
	return true
}

export function triggerMeteoriteDropNear(
	player: Player,
	registry: PlanetRegistry,
	earthCities: readonly ExclusionZone2D[],
	notifyIfBlocked: boolean,
): boolean {
	const planet = registry.getByDimension(player.dimension.id)
	if (!planet || !METEOR_ALLOWED_PLANETS.has(planet.id)) {
		if (notifyIfBlocked) {
			player.sendMessage({ translate: "world.msg.meteor_no_spot" })
		}
		return false
	}

	const exclusions: ExclusionZone2D[] = [
		...getOxygenExclusions(player.dimension.id),
	]
	if (planet.id === "earth") {
		exclusions.push(...earthCities)
	} else {
		// Protect pre-built Moon/Mars/Venus/Europa surface biodomes anchored at (0, 0).
		exclusions.push({ x: 0, z: 0, radius: 18 })
	}

	const dim = player.dimension
	let chosen: { x: number; y: number; z: number } | null = null

	for (let attempt = 0; attempt < 28; attempt += 1) {
		const angle = Math.random() * Math.PI * 2
		// Keep within default 4-chunk (64-block) simulation distance so chunk is loaded.
		const dist = 30 + Math.random() * 26
		const cx = Math.round(player.location.x + Math.cos(angle) * dist)
		const cz = Math.round(player.location.z + Math.sin(angle) * dist)

		if (
			cx <= planet.bounds.minX + 8 ||
			cx >= planet.bounds.maxX - 8 ||
			cz <= planet.bounds.minZ + 8 ||
			cz >= planet.bounds.maxZ - 8
		) {
			continue
		}
		if (!isSafeMeteoriteSpot(cx, cz, exclusions, METEORITE_SAFE_RADIUS)) {
			continue
		}
		let top = null
		try {
			top = dim.getTopmostBlock({ x: cx, z: cz })
		} catch {
			continue
		}
		if (!top || top.isLiquid) {
			continue
		}
		chosen = { x: cx, y: top.location.y, z: cz }
		break
	}

	if (!chosen) {
		if (notifyIfBlocked) {
			player.sendMessage({ translate: "world.msg.meteor_no_spot" })
		}
		return false
	}

	const target = chosen
	const planetId = planet.id
	const distBlocks = Math.round(
		Math.hypot(target.x - player.location.x, target.z - player.location.z),
	)
	const dir = directionCode(
		target.x - player.location.x,
		target.z - player.location.z,
	)

	// Animate fiery meteor descent over 16 ticks, then form crater + loot chest.
	for (let step = 0; step < 8; step += 1) {
		system.runTimeout(() => {
			const frac = step / 7
			const py = target.y + 28 * (1 - frac)
			const px = target.x + (1 - frac) * 10
			try {
				dim.spawnParticle("minecraft:lava_particle", {
					x: px,
					y: py,
					z: target.z,
				})
				dim.spawnParticle("minecraft:huge_explosion_emitter", {
					x: px,
					y: py,
					z: target.z,
				})
			} catch {
				// Particle skipped if player left chunk.
			}
		}, step * 2)
	}

	system.runTimeout(() => {
		if (!buildSafeCrater(dim, target.x, target.y, target.z)) {
			return
		}
		for (const p of world.getAllPlayers()) {
			if (p.isValid && p.dimension.id === dim.id) {
				p.playSound("random.explode", { volume: 0.7, pitch: 0.8 })
			}
		}
		world.sendMessage({
			translate: "world.msg.meteor_incoming",
			with: {
				rawtext: [
					{ text: String(distBlocks) },
					{ translate: `world.dir.${dir}` },
					{ text: String(target.x) },
					{ text: String(target.z) },
					{ translate: `world.planet.${planetId}` },
				],
			},
		})
	}, 16)

	return true
}

export function tickScheduledMeteorite(
	registry: PlanetRegistry,
	earthCities: readonly ExclusionZone2D[],
): void {
	const players = world.getAllPlayers().filter((p) => p.isValid)
	if (players.length === 0) {
		return
	}
	const lucky = players[Math.floor(Math.random() * players.length)]
	if (!lucky) {
		return
	}
	triggerMeteoriteDropNear(lucky, registry, earthCities, false)
}
