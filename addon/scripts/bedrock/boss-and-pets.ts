import {
	type Dimension,
	type Entity,
	GameMode,
	type Player,
	type Vector3,
	world,
} from "@minecraft/server"

export const SPACE_DOG_ENTITY_ID = "world:space_dog"
const MARS_TITAN_ENTITY_ID = "world:mars_titan"
const PET_OWNER_PROP = "world:pet_owner"
const PET_SIT_PROP = "world:pet_sit"
const ACTIVE_DOG_ID_PROP = "world:active_dog_id"

let titanTickCount = 0

function findSafePetPos(dimension: Dimension, base: Vector3): Vector3 {
	const offsets: [number, number][] = [
		[1.4, 1.4],
		[-1.4, 1.4],
		[1.4, -1.4],
		[-1.4, -1.4],
		[0, 0],
	]
	for (const [dx, dz] of offsets) {
		const bx = Math.floor(base.x + dx)
		const by = Math.floor(base.y)
		const bz = Math.floor(base.z + dz)
		try {
			const block = dimension.getBlock({ x: bx, y: by, z: bz })
			if (block?.isAir) {
				return { x: bx + 0.5, y: by + 0.2, z: bz + 0.5 }
			}
		} catch {
			// Fallback to owner position if chunk edge.
		}
	}
	return { x: base.x, y: base.y + 0.3, z: base.z }
}

function findPlayerSpaceDog(
	player: Player,
	dimensionIds: readonly string[],
): Entity | undefined {
	const activeId = player.getDynamicProperty(ACTIVE_DOG_ID_PROP)
	let fallback: Entity | undefined
	for (const dimId of dimensionIds) {
		try {
			const dim = world.getDimension(dimId)
			for (const e of dim.getEntities({ type: SPACE_DOG_ENTITY_ID })) {
				if (!e.isValid || e.getDynamicProperty(PET_OWNER_PROP) !== player.id) {
					continue
				}
				if (typeof activeId === "string" && e.id === activeId) {
					return e
				}
				fallback ??= e
			}
		} catch {
			// Dimension not loaded yet.
		}
	}
	return fallback
}

export function carrySpaceDogOnTeleport(
	player: Player,
	destDimension: Dimension,
	destPos: Vector3,
): void {
	if (!player.isValid) {
		return
	}
	const activeId = player.getDynamicProperty(ACTIVE_DOG_ID_PROP)
	try {
		const dogs = player.dimension.getEntities({
			type: SPACE_DOG_ENTITY_ID,
			location: player.location,
			maxDistance: 48,
		})
		for (const dog of dogs) {
			if (
				!dog.isValid ||
				dog.getDynamicProperty(PET_OWNER_PROP) !== player.id ||
				dog.getDynamicProperty(PET_SIT_PROP)
			) {
				continue
			}
			if (typeof activeId === "string" && dog.id !== activeId) {
				dog.remove()
				continue
			}
			dog.teleport(
				{ x: destPos.x + 1.2, y: destPos.y + 0.5, z: destPos.z + 1.2 },
				{ dimension: destDimension },
			)
			player.setDynamicProperty(ACTIVE_DOG_ID_PROP, dog.id)
		}
	} catch {
		// Dog teleport best-effort if old chunk already unloaded.
	}
}

export function summonOrCallSpaceDog(
	player: Player,
	dimensionIds: readonly string[],
): void {
	const existing = findPlayerSpaceDog(player, dimensionIds)
	const spawnPos = findSafePetPos(player.dimension, player.location)

	if (existing) {
		existing.setDynamicProperty(PET_SIT_PROP, false)
		existing.teleport(spawnPos, { dimension: player.dimension })
		player.setDynamicProperty(ACTIVE_DOG_ID_PROP, existing.id)
	} else {
		try {
			const dog = player.dimension.spawnEntity(SPACE_DOG_ENTITY_ID, spawnPos)
			dog.setDynamicProperty(PET_OWNER_PROP, player.id)
			dog.setDynamicProperty(PET_SIT_PROP, false)
			dog.nameTag = `★ ${player.name}`
			player.setDynamicProperty(ACTIVE_DOG_ID_PROP, dog.id)
		} catch {
			return
		}
	}

	player.sendMessage({ translate: "world.msg.dog_summoned" })
	player.playSound("mob.wolf.bark", { volume: 0.9, pitch: 1.15 })
	try {
		player.dimension.spawnParticle("minecraft:heart_particle", {
			x: spawnPos.x,
			y: spawnPos.y + 1.1,
			z: spawnPos.z,
		})
	} catch {
		// Particle best-effort.
	}
}

export function handleSpaceDogInteract(player: Player, dog: Entity): void {
	const owner = dog.getDynamicProperty(PET_OWNER_PROP)
	if (owner && owner !== player.id) {
		return
	}
	if (!owner) {
		dog.setDynamicProperty(PET_OWNER_PROP, player.id)
		dog.nameTag = `★ ${player.name}`
		player.setDynamicProperty(ACTIVE_DOG_ID_PROP, dog.id)
	}

	const currentlySitting = Boolean(dog.getDynamicProperty(PET_SIT_PROP))
	const nextSit = !currentlySitting
	dog.setDynamicProperty(PET_SIT_PROP, nextSit)
	player.sendMessage({
		translate: nextSit ? "world.msg.dog_sit" : "world.msg.dog_follow",
	})
	player.playSound("mob.wolf.bark", {
		volume: 0.8,
		pitch: nextSit ? 0.9 : 1.3,
	})
	try {
		dog.dimension.spawnParticle("minecraft:heart_particle", {
			x: dog.location.x,
			y: dog.location.y + 1.0,
			z: dog.location.z,
		})
	} catch {
		// Particle best-effort.
	}
}

export function tickSpaceDogs(dimensionIds: readonly string[]): void {
	const playersById = new Map<string, Player>()
	for (const p of world.getAllPlayers()) {
		if (p.isValid) {
			playersById.set(p.id, p)
		}
	}
	if (playersById.size === 0) {
		return
	}

	for (const dimId of dimensionIds) {
		let dogs: Entity[]
		try {
			dogs = world
				.getDimension(dimId)
				.getEntities({ type: SPACE_DOG_ENTITY_ID })
		} catch {
			continue
		}

		for (const dog of dogs) {
			if (!dog.isValid) {
				continue
			}
			const ownerId = dog.getDynamicProperty(PET_OWNER_PROP)
			if (typeof ownerId !== "string") {
				continue
			}
			const owner = playersById.get(ownerId)
			if (!owner) {
				continue
			}

			// Deduplicate reloaded stale dogs if owner summoned a newer dog in another chunk.
			const activeId = owner.getDynamicProperty(ACTIVE_DOG_ID_PROP)
			if (typeof activeId === "string" && activeId !== dog.id) {
				dog.remove()
				continue
			}

			if (dog.getDynamicProperty(PET_SIT_PROP)) {
				continue
			}

			if (dog.dimension.id !== owner.dimension.id) {
				const safePos = findSafePetPos(owner.dimension, owner.location)
				dog.teleport(safePos, { dimension: owner.dimension })
				continue
			}

			const dx = owner.location.x - dog.location.x
			const dy = owner.location.y - dog.location.y
			const dz = owner.location.z - dog.location.z
			const dist = Math.hypot(dx, dy, dz)

			if (dist > 18) {
				const safePos = findSafePetPos(owner.dimension, owner.location)
				dog.teleport(safePos, { dimension: owner.dimension })
			} else if (dist > 3.5) {
				const hLen = Math.hypot(dx, dz) || 1
				try {
					dog.applyKnockback(
						{ x: (dx / hLen) * 0.45, z: (dz / hLen) * 0.45 },
						dy > 0.8 ? 0.36 : 0.14,
					)
				} catch {
					// Skip knockback if entity state locked.
				}
			}
		}
	}
}

export function summonMartianTitan(player: Player): void {
	if (player.dimension.id !== "world:mars") {
		player.sendMessage({ translate: "world.msg.titan_need_mars" })
		return
	}

	// Cap active Martian Titans to 1 at a time so bosses don't stack.
	try {
		if (
			player.dimension.getEntities({ type: MARS_TITAN_ENTITY_ID }).length > 0
		) {
			return
		}
	} catch {
		return
	}

	const dir = player.getViewDirection()
	const len = Math.hypot(dir.x, dir.z) || 1
	const tx = Math.round(player.location.x + (dir.x / len) * 10)
	const tz = Math.round(player.location.z + (dir.z / len) * 10)
	let ty = player.location.y + 1
	try {
		const top = player.dimension.getTopmostBlock({ x: tx, z: tz })
		if (top) {
			ty = top.location.y + 1
		}
		player.dimension.spawnEntity(MARS_TITAN_ENTITY_ID, {
			x: tx + 0.5,
			y: ty,
			z: tz + 0.5,
		})
	} catch {
		return
	}

	world.sendMessage({ translate: "world.msg.titan_spawned" })
	for (const p of world.getAllPlayers()) {
		if (p.isValid && p.dimension.id === "world:mars") {
			p.playSound("mob.wither.spawn", { volume: 0.9, pitch: 0.75 })
		}
	}
}

export function tickMartianTitanBoss(): void {
	titanTickCount += 1
	// Gravity shockwave every 4 ticks of this 30-tick loop (~6 seconds).
	if (titanTickCount % 4 !== 0) {
		return
	}
	let titans: Entity[]
	try {
		titans = world
			.getDimension("world:mars")
			.getEntities({ type: MARS_TITAN_ENTITY_ID })
	} catch {
		return
	}
	if (titans.length === 0) {
		return
	}

	const marsPlayers = world
		.getAllPlayers()
		.filter(
			(p) =>
				p.isValid &&
				p.dimension.id === "world:mars" &&
				p.getGameMode() !== GameMode.Creative &&
				p.getGameMode() !== GameMode.Spectator,
		)
	if (marsPlayers.length === 0) {
		return
	}

	for (const titan of titans) {
		if (!titan.isValid) {
			continue
		}
		const near = marsPlayers.filter(
			(p) =>
				Math.hypot(
					p.location.x - titan.location.x,
					p.location.y - titan.location.y,
					p.location.z - titan.location.z,
				) <= 13,
		)
		if (near.length === 0) {
			continue
		}

		// Non-griefing Gravity Shockwave: launches nearby survival/adventure players without breaking blocks.
		for (const p of near) {
			const dx = p.location.x - titan.location.x
			const dz = p.location.z - titan.location.z
			const len = Math.hypot(dx, dz) || 1
			try {
				p.applyKnockback({ x: (dx / len) * 1.1, z: (dz / len) * 1.1 }, 0.85)
			} catch {
				// Skip if player state changed.
			}
			p.sendMessage({ translate: "world.msg.titan_shockwave" })
			p.playSound("mob.ravager.roar", { volume: 0.8, pitch: 0.8 })
		}
		try {
			for (let i = 0; i < 8; i += 1) {
				const a = (i / 8) * Math.PI * 2
				titan.dimension.spawnParticle("minecraft:lava_particle", {
					x: titan.location.x + Math.cos(a) * 3.5,
					y: titan.location.y + 1.0,
					z: titan.location.z + Math.sin(a) * 3.5,
				})
			}
		} catch {
			// Particle best-effort.
		}
	}
}

export function handleBossDeath(deadEntity: Entity): void {
	if (deadEntity.typeId !== MARS_TITAN_ENTITY_ID) {
		return
	}
	world.sendMessage({ translate: "world.msg.titan_defeated" })
	for (const p of world.getAllPlayers()) {
		if (p.isValid && p.dimension.id === deadEntity.dimension.id) {
			p.playSound("ui.toast.challenge_complete")
		}
	}
}
