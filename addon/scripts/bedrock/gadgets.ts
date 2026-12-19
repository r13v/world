import {
	Direction,
	type Entity,
	EntityEquippableComponent,
	EntityInventoryComponent,
	EntityRidingComponent,
	EquipmentSlot,
	GameMode,
	ItemStack,
	type Player,
	system,
	world,
} from "@minecraft/server"

export const JETPACK_ITEM_ID = "world:jetpack"
export const MINING_LASER_ITEM_ID = "world:mining_laser"
export const GRAVITY_SWORD_ITEM_ID = "world:gravity_sword"
export const ROVER_PLACER_ITEM_ID = "world:rover_placer"
export const DOG_WHISTLE_ITEM_ID = "world:dog_whistle"
const ROVER_ENTITY_ID = "world:rover"

const LASER_COOLDOWN_TICKS = 8
const lastLaserTickByPlayer = new Map<string, number>()

const PROTECTED_LASER_BLOCKS = new Set([
	"minecraft:bedrock",
	"minecraft:barrier",
	"minecraft:border_block",
	"minecraft:allow",
	"minecraft:deny",
	"minecraft:command_block",
	"minecraft:repeating_command_block",
	"minecraft:chain_command_block",
	"minecraft:structure_block",
	"minecraft:jigsaw",
	"minecraft:end_portal",
	"minecraft:end_portal_frame",
	"minecraft:end_gateway",
	"minecraft:portal",
	"minecraft:reinforced_deepslate",
	"minecraft:chest",
	"minecraft:trapped_chest",
	"minecraft:ender_chest",
	"minecraft:barrel",
	"minecraft:shulker_box",
	"minecraft:undyed_shulker_box",
	"world:oxygen_generator",
])

const GRAVITY_SWORD_IMMUNE_ENTITIES = new Set([
	"world:rocket",
	"world:rover",
	"world:space_dog",
	"world:city_merchant",
])

let jetpackSoundCounter = 0

function isProtectedLaserBlock(typeId: string): boolean {
	return PROTECTED_LASER_BLOCKS.has(typeId) || typeId.endsWith("_sign")
}

function isWearingJetpack(player: Player): boolean {
	const equip = player.getComponent(EntityEquippableComponent.componentId)
	if (!(equip instanceof EntityEquippableComponent)) {
		return false
	}
	return equip.getEquipment(EquipmentSlot.Chest)?.typeId === JETPACK_ITEM_ID
}

function isRidingVehicle(player: Player): boolean {
	return player.getComponent(EntityRidingComponent.componentId) !== undefined
}

export function tickJetpacks(): void {
	jetpackSoundCounter += 1
	for (const player of world.getAllPlayers()) {
		if (
			!player.isValid ||
			!isWearingJetpack(player) ||
			player.isFlying ||
			player.getGameMode() === GameMode.Spectator ||
			isRidingVehicle(player)
		) {
			continue
		}

		// Controls (2A): Hold Jump for thrust; hold Sneak in air for gentle hover/descent.
		if (player.isJumping) {
			const view = player.getViewDirection()
			const horizLen = Math.hypot(view.x, view.z)
			const nx = horizLen > 0.05 ? (view.x / horizLen) * 0.42 : 0
			const nz = horizLen > 0.05 ? (view.z / horizLen) * 0.42 : 0
			player.applyKnockback({ x: nx, z: nz }, 0.46)
			player.addEffect("slow_falling", 25, {
				amplifier: 0,
				showParticles: false,
			})
			const loc = player.location
			try {
				player.dimension.spawnParticle("minecraft:basic_flame_particle", {
					x: loc.x,
					y: loc.y + 0.15,
					z: loc.z,
				})
				player.dimension.spawnParticle("minecraft:basic_smoke_particle", {
					x: loc.x,
					y: loc.y,
					z: loc.z,
				})
			} catch {
				// Particle spawn skipped in unloaded chunk edge.
			}
			if (jetpackSoundCounter % 4 === 0) {
				player.playSound("mob.blaze.shoot", { volume: 0.35, pitch: 1.4 })
			}
		} else if (!player.isOnGround && player.isSneaking) {
			player.addEffect("slow_falling", 20, {
				amplifier: 0,
				showParticles: false,
			})
			player.applyKnockback({ x: 0, z: 0 }, 0.08)
			const loc = player.location
			try {
				player.dimension.spawnParticle("minecraft:basic_smoke_particle", {
					x: loc.x,
					y: loc.y + 0.1,
					z: loc.z,
				})
			} catch {
				// Particle spawn skipped in unloaded chunk edge.
			}
		}
	}
}

export function fireMiningLaser(player: Player): void {
	const mode = player.getGameMode()
	if (mode === GameMode.Adventure || mode === GameMode.Spectator) {
		return
	}

	const now = system.currentTick
	const last = lastLaserTickByPlayer.get(player.id) ?? -LASER_COOLDOWN_TICKS
	if (now - last < LASER_COOLDOWN_TICKS) {
		return
	}
	lastLaserTickByPlayer.set(player.id, now)

	const hit = player.getBlockFromViewDirection({
		maxDistance: 7,
		includeLiquidBlocks: false,
		includePassableBlocks: false,
	})
	if (!hit) {
		return
	}

	const center = hit.block.location
	const dim = player.dimension
	const face = hit.face
	const setAirCmd = mode === GameMode.Creative ? "air" : "air destroy"

	// Spawn visible laser beam particles from player eye to target block.
	const eye = player.getHeadLocation()
	const dx = center.x + 0.5 - eye.x
	const dy = center.y + 0.5 - eye.y
	const dz = center.z + 0.5 - eye.z
	for (let step = 1; step <= 6; step += 1) {
		const t = step / 6
		try {
			dim.spawnParticle("minecraft:endrod", {
				x: eye.x + dx * t,
				y: eye.y + dy * t,
				z: eye.z + dz * t,
			})
		} catch {
			// Skip particle if outside render chunk.
		}
	}

	let broken = 0
	for (let a = -1; a <= 1; a += 1) {
		for (let b = -1; b <= 1; b += 1) {
			let bx = center.x
			let by = center.y
			let bz = center.z
			if (face === Direction.Up || face === Direction.Down) {
				bx += a
				bz += b
			} else if (face === Direction.North || face === Direction.South) {
				bx += a
				by += b
			} else {
				bz += a
				by += b
			}

			let targetBlock = null
			try {
				targetBlock = dim.getBlock({ x: bx, y: by, z: bz })
			} catch {
				continue
			}
			if (
				!targetBlock ||
				targetBlock.isAir ||
				targetBlock.isLiquid ||
				isProtectedLaserBlock(targetBlock.typeId)
			) {
				continue
			}

			try {
				dim.runCommand(`setblock ${bx} ${by} ${bz} ${setAirCmd}`)
				broken += 1
			} catch {
				// Ignore block outside world bounds.
			}
		}
	}

	if (broken > 0) {
		player.playSound("beacon.activate", { volume: 0.45, pitch: 1.7 })
	}
}

export function handleGravitySwordHit(attacker: Player, target: Entity): void {
	if (!target.isValid) {
		return
	}
	if (
		GRAVITY_SWORD_IMMUNE_ENTITIES.has(target.typeId) ||
		target.typeId.startsWith("world:planet_")
	) {
		return
	}
	const equip = attacker.getComponent(EntityEquippableComponent.componentId)
	if (!(equip instanceof EntityEquippableComponent)) {
		return
	}
	if (
		equip.getEquipment(EquipmentSlot.Mainhand)?.typeId !== GRAVITY_SWORD_ITEM_ID
	) {
		return
	}

	const dir = attacker.getViewDirection()
	const len = Math.hypot(dir.x, dir.z) || 1
	try {
		target.applyKnockback(
			{ x: (dir.x / len) * 1.15, z: (dir.z / len) * 1.15 },
			1.25,
		)
		target.addEffect("levitation", 55, { amplifier: 1, showParticles: true })
		const loc = target.location
		target.dimension.spawnParticle("minecraft:dragon_breath_trail", {
			x: loc.x,
			y: loc.y + 1.0,
			z: loc.z,
		})
	} catch {
		// Target may have died immediately on the hit.
	}
	attacker.playSound("mob.shulker.shoot", { volume: 0.8, pitch: 0.9 })
}

export function deployRoverForPlayer(player: Player): void {
	if (player.dimension.id === "world:orbit") {
		return
	}
	const hit = player.getBlockFromViewDirection({
		maxDistance: 6,
		includeLiquidBlocks: false,
	})

	let bx: number
	let by: number
	let bz: number
	if (hit) {
		const loc = hit.block.location
		bx = loc.x
		by = loc.y
		bz = loc.z
		if (hit.face === Direction.Up) by += 1
		else if (hit.face === Direction.Down) by -= 2
		else if (hit.face === Direction.North) bz -= 1
		else if (hit.face === Direction.South) bz += 1
		else if (hit.face === Direction.East) bx += 1
		else if (hit.face === Direction.West) bx -= 1
	} else {
		const dir = player.getViewDirection()
		const len = Math.hypot(dir.x, dir.z) || 1
		bx = Math.floor(player.location.x + (dir.x / len) * 2.5)
		by = Math.floor(player.location.y)
		bz = Math.floor(player.location.z + (dir.z / len) * 2.5)
	}

	try {
		const feetBlock = player.dimension.getBlock({ x: bx, y: by, z: bz })
		const headBlock = player.dimension.getBlock({ x: bx, y: by + 1, z: bz })
		if (!feetBlock?.isAir || !headBlock?.isAir) {
			return
		}
		player.dimension.spawnEntity(ROVER_ENTITY_ID, {
			x: bx + 0.5,
			y: by + 0.1,
			z: bz + 0.5,
		})
	} catch {
		return
	}

	if (player.getGameMode() !== GameMode.Creative) {
		const inv = player.getComponent(EntityInventoryComponent.componentId)
		if (inv instanceof EntityInventoryComponent && inv.container) {
			const slot = inv.container.getSlot(player.selectedSlotIndex)
			const item = slot.getItem()
			if (item && item.typeId === ROVER_PLACER_ITEM_ID) {
				if (item.amount > 1) {
					slot.setItem(new ItemStack(ROVER_PLACER_ITEM_ID, item.amount - 1))
				} else {
					slot.setItem(undefined)
				}
			}
		}
	}

	player.sendMessage({ translate: "world.msg.rover_deployed" })
	player.playSound("random.anvil_use", { volume: 0.6, pitch: 1.3 })
}

export function clearGadgetCooldown(playerId: string): void {
	lastLaserTickByPlayer.delete(playerId)
}
