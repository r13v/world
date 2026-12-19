import { type Block, type Player, world } from "@minecraft/server"
import {
	type ExclusionZone2D,
	isInsideOxygenDome,
	OXYGEN_DOME_RADIUS,
	type OxygenGeneratorPoint,
} from "../core/gameplay.ts"

export const OXYGEN_GENERATOR_BLOCK_ID = "world:oxygen_generator"
const OXYGEN_GENERATORS_PROP = "world:o2_generators"
const MAX_GENERATORS = 64

let cachedGenerators: OxygenGeneratorPoint[] | null = null

function loadGenerators(): OxygenGeneratorPoint[] {
	if (cachedGenerators !== null) {
		return cachedGenerators
	}
	const raw = world.getDynamicProperty(OXYGEN_GENERATORS_PROP)
	if (typeof raw !== "string" || raw.length === 0) {
		cachedGenerators = []
		return cachedGenerators
	}
	try {
		const parsed = JSON.parse(raw) as unknown
		if (Array.isArray(parsed)) {
			cachedGenerators = parsed.filter(
				(g): g is OxygenGeneratorPoint =>
					typeof g === "object" &&
					g !== null &&
					typeof (g as OxygenGeneratorPoint).dimensionId === "string" &&
					typeof (g as OxygenGeneratorPoint).x === "number" &&
					typeof (g as OxygenGeneratorPoint).y === "number" &&
					typeof (g as OxygenGeneratorPoint).z === "number",
			)
			return cachedGenerators
		}
	} catch {
		// Corrupted property resets cleanly.
	}
	cachedGenerators = []
	return cachedGenerators
}

function saveGenerators(list: OxygenGeneratorPoint[]): void {
	cachedGenerators = list
	world.setDynamicProperty(OXYGEN_GENERATORS_PROP, JSON.stringify(list))
}

export function registerOxygenGenerator(player: Player, block: Block): void {
	const list = [...loadGenerators()]
	const { x, y, z } = block.location
	const dimId = block.dimension.id
	const exists = list.some(
		(g) => g.dimensionId === dimId && g.x === x && g.y === y && g.z === z,
	)
	if (!exists) {
		if (list.length >= MAX_GENERATORS) {
			list.shift()
		}
		list.push({ dimensionId: dimId, x, y, z })
		saveGenerators(list)
	}
	player.sendMessage({ translate: "world.msg.o2_placed" })
	player.playSound("beacon.power", { volume: 0.8, pitch: 1.25 })
}

export function unregisterOxygenGenerator(
	player: Player | undefined,
	dimensionId: string,
	pos: { x: number; y: number; z: number },
): void {
	const list = loadGenerators()
	const filtered = list.filter(
		(g) =>
			!(
				g.dimensionId === dimensionId &&
				g.x === pos.x &&
				g.y === pos.y &&
				g.z === pos.z
			),
	)
	if (filtered.length !== list.length) {
		saveGenerators(filtered)
		player?.sendMessage({ translate: "world.msg.o2_removed" })
	}
}

export function isPlayerInOxygenDome(player: Player): boolean {
	return isInsideOxygenDome(
		player.dimension.id,
		player.location,
		loadGenerators(),
		OXYGEN_DOME_RADIUS,
	)
}

export function getOxygenExclusions(dimensionId: string): ExclusionZone2D[] {
	return loadGenerators()
		.filter((g) => g.dimensionId === dimensionId)
		.map((g) => ({ x: g.x, z: g.z }))
}

export function tickOxygenDomeVisuals(): void {
	const list = loadGenerators()
	if (list.length === 0) {
		return
	}
	const players = world.getAllPlayers().filter((p) => p.isValid)
	let mutated = false
	const alive: OxygenGeneratorPoint[] = []

	for (const g of list) {
		const nearPlayer = players.find(
			(p) =>
				p.dimension.id === g.dimensionId &&
				Math.hypot(p.location.x - g.x, p.location.z - g.z) <= 42,
		)
		if (!nearPlayer) {
			alive.push(g)
			continue
		}

		// Verify block still exists in loaded chunk.
		try {
			const block = nearPlayer.dimension.getBlock({ x: g.x, y: g.y, z: g.z })
			if (block && block.typeId !== OXYGEN_GENERATOR_BLOCK_ID) {
				mutated = true
				continue
			}
		} catch {
			alive.push(g)
			continue
		}
		alive.push(g)

		// Emit gentle cyan mist at the generator core and perimeter hints.
		try {
			nearPlayer.dimension.spawnParticle("minecraft:endrod", {
				x: g.x + 0.5,
				y: g.y + 1.4,
				z: g.z + 0.5,
			})
			for (let i = 0; i < 6; i += 1) {
				const angle = (i / 6) * Math.PI * 2 + (Date.now() % 6000) / 1000
				nearPlayer.dimension.spawnParticle("minecraft:endrod", {
					x: g.x + 0.5 + Math.cos(angle) * OXYGEN_DOME_RADIUS,
					y: g.y + 1.5,
					z: g.z + 0.5 + Math.sin(angle) * OXYGEN_DOME_RADIUS,
				})
			}
		} catch {
			// Skip particles on unloaded perimeter edge.
		}
	}

	if (mutated) {
		saveGenerators(alive)
	}
}
