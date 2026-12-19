import { type Dimension, type Vector3, world } from "@minecraft/server"

const PLANET_MOB_MAP = new Map<string, string>([
	["world:moon", "world:lunar_walker"],
	["world:mars", "world:mars_stalker"],
	["world:venus", "world:venus_wisp"],
])

const MAX_NEARBY_MOBS = 3
const CHECK_RADIUS = 48
const MIN_SPAWN_DIST = 16
const MAX_SPAWN_DIST = 26

const warnedSpawnErrors = new Set<string>()

function findSafeSpawnSpot(
	dimension: Dimension,
	originX: number,
	originY: number,
	originZ: number,
): Vector3 | null {
	const bx = Math.floor(originX)
	const bz = Math.floor(originZ)
	const startY = Math.min(240, Math.floor(originY) + 12)
	const endY = Math.max(-50, Math.floor(originY) - 14)

	for (let y = startY; y >= endY; y -= 1) {
		const ground = dimension.getBlock({ x: bx, y, z: bz })
		const feet = dimension.getBlock({ x: bx, y: y + 1, z: bz })
		const head = dimension.getBlock({ x: bx, y: y + 2, z: bz })
		if (!ground || !feet || !head) {
			return null
		}
		if (ground.isAir || ground.isLiquid) {
			continue
		}
		if (feet.isAir && head.isAir) {
			return { x: bx + 0.5, y: y + 1, z: bz + 0.5 }
		}
	}
	return null
}

export function tickPlanetaryMobSpawner(): void {
	for (const player of world.getAllPlayers()) {
		if (!player.isValid) {
			continue
		}
		const mobType = PLANET_MOB_MAP.get(player.dimension.id)
		if (!mobType) {
			continue
		}

		const loc = player.location
		const nearby = player.dimension.getEntities({
			type: mobType,
			location: loc,
			maxDistance: CHECK_RADIUS,
		})
		if (nearby.length >= MAX_NEARBY_MOBS) {
			continue
		}

		const angle = Math.random() * Math.PI * 2
		const dist =
			MIN_SPAWN_DIST + Math.random() * (MAX_SPAWN_DIST - MIN_SPAWN_DIST)
		const targetX = loc.x + Math.cos(angle) * dist
		const targetZ = loc.z + Math.sin(angle) * dist

		const spot = findSafeSpawnSpot(player.dimension, targetX, loc.y, targetZ)
		if (!spot) {
			continue
		}

		try {
			player.dimension.spawnEntity(mobType, spot)
		} catch (err) {
			if (!warnedSpawnErrors.has(mobType)) {
				warnedSpawnErrors.add(mobType)
				const msg = err instanceof Error ? err.message : String(err)
				player.sendMessage(`[world] Mob spawn warning (${mobType}): ${msg}`)
			}
		}
	}
}
