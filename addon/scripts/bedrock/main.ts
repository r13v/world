import {
	CommandPermissionLevel,
	type CustomCommandOrigin,
	CustomCommandParamType,
	type CustomCommandResult,
	CustomCommandStatus,
	type Dimension,
	EasingType,
	EntityDamageCause,
	EntityEquippableComponent,
	EntityRideableComponent,
	EntityRidingComponent,
	EquipmentSlot,
	GameMode,
	ItemStack,
	Player,
	system,
	type Vector3,
	world,
} from "@minecraft/server"
import rawCitiesConfig from "../../../config/cities.json" with { type: "json" }
import rawLandmarksConfig from "../../../config/landmarks.json" with {
	type: "json",
}
import rawPlanetsConfig from "../../../config/planets.json" with {
	type: "json",
}
import {
	Atmosphere,
	BodyState,
	type EngineEffect,
	FlightIntent,
	type FlightIntentComponent,
	Location,
	Telemetry,
	Vehicle,
	View,
} from "../core/components.ts"
import { EcsWorld, type EntityId } from "../core/ecs.ts"
import { PlanetRegistry } from "../core/planet-registry.ts"
import {
	createFlightSystem,
	createPhysicsSystem,
	createTransitionSystem,
} from "../core/systems.ts"
import type {
	LandmarkDefinition,
	LandmarksConfig,
	PlanetsConfig,
} from "../core/types.ts"

import {
	carrySpaceDogOnTeleport,
	handleBossDeath,
	handleSpaceDogInteract,
	SPACE_DOG_ENTITY_ID,
	summonMartianTitan,
	summonOrCallSpaceDog,
	tickMartianTitanBoss,
	tickSpaceDogs,
} from "./boss-and-pets.ts"
import {
	buildEarthCityIndex,
	findNearestCities,
	formatGeoCompact,
	getExplorerCounts,
	syncExplorerNametag,
	tickCityLifeAndDiscoveries,
} from "./city-life.ts"
import {
	clearGadgetCooldown,
	DOG_WHISTLE_ITEM_ID,
	deployRoverForPlayer,
	fireMiningLaser,
	GRAVITY_SWORD_ITEM_ID,
	handleGravitySwordHit,
	JETPACK_ITEM_ID,
	MINING_LASER_ITEM_ID,
	ROVER_PLACER_ITEM_ID,
	tickJetpacks,
} from "./gadgets.ts"
import { ensureIssStationBuilt, isIssStationBuilt } from "./iss-station.ts"
import { CITY_MERCHANT_ENTITY_ID, openCityMerchantMenu } from "./merchants.ts"
import {
	tickScheduledMeteorite,
	triggerMeteoriteDropNear,
} from "./meteorites.ts"
import {
	isMinigameActiveForPlayer,
	startCityHideAndSeek,
	startPeakRace,
	stopActiveMinigame,
	tickMinigames,
} from "./minigames.ts"
import { tickPlanetaryMobSpawner } from "./mob-spawner.ts"
import {
	isPlayerInOxygenDome,
	OXYGEN_GENERATOR_BLOCK_ID,
	registerOxygenGenerator,
	tickOxygenDomeVisuals,
	unregisterOxygenGenerator,
} from "./oxygen-bases.ts"
import {
	openRocketDestinationMenu,
	openSpaceRemoteMenu,
	type SpaceRemoteDeps,
} from "./remote-ui.ts"

const TICK_INTERVAL = 2 // 10 Hz (0.1s per tick)
const TICK_DT_SECONDS = TICK_INTERVAL / 20
const MOB_SPAWN_INTERVAL = 80 // 4s per check
const CITY_LIFE_INTERVAL = 30 // 1.5s per check
const MAP_HUD_INTERVAL = 10 // 0.5s GPS refresh when holding map
const PET_FOLLOW_INTERVAL = 20 // 1s pet follow & cross-planet sync
const METEOR_DROP_INTERVAL = 4800 // ~4 minutes between auto meteorite drops
const ROCKET_ASCENT_BLOCKS = 34
const ROCKET_CREW_RADIUS = 8
const PAD_RADIUS = 2
const MAX_CHUNK_WAIT_TICKS = 40

const ROCKET_ENTITY_ID = "world:rocket"
const ROCKET_PLACER_ITEM_ID = "world:rocket_placer"
const FLIGHT_COMPUTER_ITEM_ID = "world:flight_computer"
const SPACE_HELMET_ITEM_ID = "world:space_helmet"
const SPACE_REMOTE_ITEM_ID = "world:space_remote"
const FILLED_MAP_ITEM_ID = "minecraft:filled_map"
const EARTH_ATLAS_STRUCTURE_ID = "world:earth_atlas_drop"
const REMOTE_GRANTED_PROP = "world:remote_granted"
const ATLAS_GRANTED_PROP = "world:atlas_granted"
const ORBIT_NUDGE_DISTANCE = 8

const registry = new PlanetRegistry(rawPlanetsConfig as PlanetsConfig)
const featuredLandmarks = (rawLandmarksConfig as LandmarksConfig).landmarks
const allPlaces: LandmarkDefinition[] = [
	...featuredLandmarks,
	...(rawCitiesConfig as LandmarksConfig).landmarks,
]
const landmarksById = new Map<string, LandmarkDefinition>(
	allPlaces.map((lm) => [lm.id, lm]),
)
const earthCityIndex = buildEarthCityIndex(registry, allPlaces)
const allDimensionIds = [
	...registry.all().map((p) => p.dimensionId),
	registry.orbit.dimensionId,
]
const effects: EngineEffect[] = []
const ecs = new EcsWorld()
ecs.addSystem(createFlightSystem(registry, effects))
ecs.addSystem(createTransitionSystem(registry, effects))
ecs.addSystem(createPhysicsSystem(registry, effects))

const playerToEntity = new Map<string, EntityId>()
const entityToPlayerId = new Map<EntityId, string>()
const orbitalCameraActive = new Set<string>()
const rocketCrewByPilot = new Map<string, string[]>()
const countdownActivePilots = new Set<string>()
let warnedParticleFailure = false

function formatError(err: unknown): string {
	return err instanceof Error ? err.message : String(err)
}

function requirePlayer(origin: CustomCommandOrigin): Player | null {
	const entity = origin.sourceEntity
	return entity instanceof Player ? entity : null
}

function resolveDimension(dimensionId: string): {
	dimension: Dimension | null
	error: string | null
} {
	try {
		return { dimension: world.getDimension(dimensionId), error: null }
	} catch (err) {
		return { dimension: null, error: formatError(err) }
	}
}

function ensurePlayerEntity(player: Player): EntityId {
	const existing = playerToEntity.get(player.id)
	if (existing !== undefined) {
		return existing
	}

	const entityId = ecs.createEntity()
	playerToEntity.set(player.id, entityId)
	entityToPlayerId.set(entityId, player.id)

	const loc = player.location
	ecs.set(entityId, Location, {
		dimensionId: player.dimension.id,
		pos: { x: loc.x, y: loc.y, z: loc.z },
	})
	ecs.set(entityId, BodyState, {
		mode: registry.isOrbitDimension(player.dimension.id) ? "orbit" : "surface",
		planetId: registry.getByDimension(player.dimension.id)?.id ?? null,
		lastGeo: { lat: 0, lon: 0 },
		transitionCooldownSeconds: 0,
	})
	ecs.set(entityId, Atmosphere, {
		oxygen: 100,
		maxOxygen: 100,
		hasSuit: false,
		inOxygenZone: false,
		suffocating: false,
		suffocationTickAccum: 0,
		heatTickAccum: 0,
	})
	ecs.set(entityId, Vehicle, {
		ridingRocket: false,
		launching: false,
		thrustSpeed: 0,
		targetPlanetId: null,
		launchCeilingY: 0,
	})
	ecs.set(entityId, Telemetry, {
		hudCooldownSeconds: 0,
		targetedPlanetId: null,
		targetedGeo: null,
	})
	return entityId
}

function findPlayerByEntity(entityId: EntityId): Player | undefined {
	const playerId = entityToPlayerId.get(entityId)
	if (!playerId) {
		return undefined
	}
	return world.getAllPlayers().find((p) => p.id === playerId)
}

function getRiddenRocket(player: Player) {
	const riding = player.getComponent(EntityRidingComponent.componentId)
	if (!(riding instanceof EntityRidingComponent)) {
		return undefined
	}
	const ridden = riding.entityRidingOn
	return ridden.typeId === ROCKET_ENTITY_ID ? ridden : undefined
}

function ejectAndRemoveRiddenRocket(player: Player): void {
	const rocket = getRiddenRocket(player)
	if (!rocket?.isValid) {
		return
	}
	const rideable = rocket.getComponent(EntityRideableComponent.componentId)
	if (rideable instanceof EntityRideableComponent) {
		rideable.ejectRider(player)
	}
	rocket.remove()
}

function isWearingSpaceHelmet(player: Player): boolean {
	const equip = player.getComponent(EntityEquippableComponent.componentId)
	if (!(equip instanceof EntityEquippableComponent)) {
		return false
	}
	return equip.getEquipment(EquipmentSlot.Head)?.typeId === SPACE_HELMET_ITEM_ID
}

function applyFog(player: Player, fogId: string | null): void {
	const { fogUserId } = registry.orbit
	try {
		player.runCommand(`fog @s remove ${fogUserId}`)
		if (fogId) {
			player.runCommand(`fog @s push ${fogId} ${fogUserId}`)
		}
	} catch (err) {
		player.sendMessage(`[world] Fog warning: ${formatError(err)}`)
	}
}

function ensureOrbitPlanetsSpawned(
	player: Player,
	dimension: Dimension,
	attempt = 0,
): void {
	ensureIssStationBuilt(dimension, player)
	let pendingChunk = false
	for (const planet of registry.all()) {
		const { entityId, center } = planet.orbit
		if (dimension.getEntities({ type: entityId }).length > 0) {
			continue
		}
		try {
			if (!dimension.getBlock(center)) {
				pendingChunk = true
				continue
			}
			dimension.spawnEntity(entityId, center)
		} catch (err) {
			if (attempt < 12) {
				pendingChunk = true
			} else if (player.isValid) {
				player.sendMessage(
					`[world] ERROR spawning ${entityId}: ${formatError(err)}`,
				)
			}
		}
	}
	if (pendingChunk && attempt < 12) {
		system.runTimeout(() => {
			if (player.isValid && player.dimension.id === dimension.id) {
				ensureOrbitPlanetsSpawned(player, dimension, attempt + 1)
			}
		}, 5)
	}
}

function clampToPlanetChunks(dimensionId: string, target: Vector3): Vector3 {
	const planet = registry.getByDimension(dimensionId)
	if (!planet) {
		return target
	}
	return {
		x: Math.max(planet.bounds.minX, Math.min(planet.bounds.maxX - 1, target.x)),
		y: target.y,
		z: Math.max(planet.bounds.minZ, Math.min(planet.bounds.maxZ - 1, target.z)),
	}
}

function landOnSurfaceOrPad(
	player: Player,
	dimension: Dimension,
	target: Vector3,
	fallbackBlockId: string,
	forcePad: boolean,
	onReady?: () => void,
): void {
	const padX = Math.floor(target.x)
	const padY = Math.floor(target.y) - 1
	const padZ = Math.floor(target.z)
	let waitedTicks = 0

	const intervalId = system.runInterval(() => {
		waitedTicks += 1
		if (!player.isValid || player.dimension.id !== dimension.id) {
			system.clearRun(intervalId)
			return
		}

		const probe = dimension.getBlock({ x: padX, y: padY, z: padZ })
		if (!probe) {
			if (waitedTicks >= MAX_CHUNK_WAIT_TICKS) {
				system.clearRun(intervalId)
				player.sendMessage(
					`[world] ERROR: chunk at (${padX}, ${padY}, ${padZ}) in ${dimension.id} did not load`,
				)
			}
			return
		}

		system.clearRun(intervalId)
		let landingPadY = padY
		if (!forcePad) {
			const topBlock = dimension.getTopmostBlock({ x: padX, z: padZ })
			if (topBlock && !topBlock.isLiquid) {
				player.teleport(
					{ x: padX + 0.5, y: topBlock.location.y + 1.5, z: padZ + 0.5 },
					{ dimension },
				)
				onReady?.()
				return
			}
			if (topBlock?.isLiquid) {
				landingPadY = topBlock.location.y + 1
			}
		}

		for (let dx = -PAD_RADIUS; dx <= PAD_RADIUS; dx += 1) {
			for (let dz = -PAD_RADIUS; dz <= PAD_RADIUS; dz += 1) {
				dimension
					.getBlock({ x: padX + dx, y: landingPadY, z: padZ + dz })
					?.setType(fallbackBlockId)
			}
		}
		player.teleport(
			{ x: padX + 0.5, y: landingPadY + 1.5, z: padZ + 0.5 },
			{ dimension },
		)
		onReady?.()
	}, 1)
}

function executeEffect(effect: EngineEffect): void {
	const player = findPlayerByEntity(effect.entityId)
	if (!player?.isValid) {
		return
	}

	switch (effect.kind) {
		case "set-fog":
			applyFog(player, effect.fogId)
			return
		case "apply-orbit-zero-g": {
			const mode = player.getGameMode()
			if (mode !== GameMode.Creative && mode !== GameMode.Spectator) {
				player.addEffect("slow_falling", 15, {
					amplifier: 0,
					showParticles: false,
				})
			}
			return
		}
		case "apply-gravity": {
			if (effect.gravityScale < 0.99) {
				let jumpAmp = 0
				if (effect.gravityScale <= 0.25) {
					jumpAmp = 2
				} else if (effect.gravityScale <= 0.6) {
					jumpAmp = 1
				}
				player.addEffect("slow_falling", 15, {
					amplifier: 0,
					showParticles: false,
				})
				player.addEffect("jump_boost", 15, {
					amplifier: jumpAmp,
					showParticles: false,
				})
			} else if (effect.gravityScale > 1.2) {
				const mode = player.getGameMode()
				if (mode !== GameMode.Creative && mode !== GameMode.Spectator) {
					player.addEffect("slowness", 15, {
						amplifier: 1,
						showParticles: false,
					})
					const vel = player.getVelocity()
					if (vel.y > 0.15) {
						player.applyImpulse({ x: 0, y: -0.18, z: 0 })
					}
				}
			}
			return
		}
		case "oxygen-alert":
			player.sendMessage({ translate: "world.msg.no_oxygen" })
			return
		case "suffocation-damage":
			player.applyDamage(effect.amount, {
				cause: EntityDamageCause.suffocation,
			})
			return
		case "ambient-heat-damage":
			player.applyDamage(effect.amount, {
				cause: EntityDamageCause.fire,
			})
			return
		case "hud-update":
			if (
				!isMinigameActiveForPlayer(player.id) ||
				effect.text.includes("NO O2!")
			) {
				player.onScreenDisplay.setActionBar(effect.text)
			}
			return
		case "rocket-thrust": {
			const rocket = getRiddenRocket(player)
			if (!rocket?.isValid) {
				return
			}
			const rLoc = rocket.location
			rocket.teleport(
				{ x: rLoc.x, y: rLoc.y + effect.verticalSpeed, z: rLoc.z },
				{ dimension: rocket.dimension },
			)
			try {
				rocket.dimension.spawnParticle("minecraft:basic_flame_particle", {
					x: rLoc.x,
					y: rLoc.y - 0.5,
					z: rLoc.z,
				})
				rocket.dimension.spawnParticle("minecraft:campfire_smoke_particle", {
					x: rLoc.x,
					y: rLoc.y - 1.0,
					z: rLoc.z,
				})
			} catch (err) {
				if (!warnedParticleFailure) {
					warnedParticleFailure = true
					player.sendMessage(
						`[world] Rocket particle warning: ${formatError(err)}`,
					)
				}
			}
			return
		}
		case "teleport": {
			const { dimension, error } = resolveDimension(effect.dimensionId)
			if (!dimension) {
				player.sendMessage(
					`[world] ERROR: failed to resolve ${effect.dimensionId}: ${error ?? "unknown error"}`,
				)
				return
			}

			ejectAndRemoveRiddenRocket(player)

			if (effect.fade) {
				player.camera.fade({
					fadeColor: { red: 0, green: 0, blue: 0 },
					fadeTime: { fadeInTime: 0.25, holdTime: 0.3, fadeOutTime: 0.4 },
				})
			}

			const isOrbit = registry.isOrbitDimension(effect.dimensionId)
			const targetPos = isOrbit
				? effect.pos
				: clampToPlanetChunks(effect.dimensionId, effect.pos)
			carrySpaceDogOnTeleport(player, dimension, targetPos)
			player.teleport(targetPos, { dimension })

			const crewIds = rocketCrewByPilot.get(player.id)
			if (crewIds) {
				rocketCrewByPilot.delete(player.id)
				for (const mateId of crewIds) {
					const mate = world
						.getAllPlayers()
						.find((p) => p.isValid && p.id === mateId)
					if (mate) {
						const mateEntityId = ensurePlayerEntity(mate)
						if (isOrbit) {
							ecs.set(mateEntityId, FlightIntent, { forceOrbit: true })
						} else {
							const destPlanet = registry.getByDimension(effect.dimensionId)
							if (destPlanet) {
								ecs.set(
									mateEntityId,
									FlightIntent,
									defaultLandingIntent(destPlanet.id),
								)
							}
						}
					}
				}
			}

			if (isOrbit) {
				// Avoid overwriting the ISS interior floor once the station is built.
				if (isIssStationBuilt()) {
					player.teleport({ x: 0.5, y: 64.5, z: 0.5 }, { dimension })
					ensureOrbitPlanetsSpawned(player, dimension)
				} else {
					landOnSurfaceOrPad(
						player,
						dimension,
						targetPos,
						"minecraft:tinted_glass",
						true,
						() => {
							ensureOrbitPlanetsSpawned(player, dimension)
							player.teleport({ x: 0.5, y: 64.5, z: 0.5 }, { dimension })
						},
					)
				}
			} else {
				landOnSurfaceOrPad(
					player,
					dimension,
					targetPos,
					"minecraft:stone",
					false,
				)
			}
			return
		}
	}
}

function startRocketLaunchTo(player: Player, targetPlanetId: string): boolean {
	const entityId = ensurePlayerEntity(player)
	const rocket = getRiddenRocket(player)
	if (!rocket) {
		player.sendMessage({ translate: "world.msg.board_first" })
		return false
	}
	const vehicle = ecs.get(entityId, Vehicle)
	if (vehicle?.launching || countdownActivePilots.has(player.id)) {
		return true
	}

	// Gather nearby friends within ROCKET_CREW_RADIUS so everyone launches together.
	const origin = player.location
	const crewIds: string[] = []
	for (const other of world.getAllPlayers()) {
		if (
			!other.isValid ||
			other.id === player.id ||
			other.dimension.id !== player.dimension.id
		) {
			continue
		}
		const ol = other.location
		const dist = Math.hypot(ol.x - origin.x, ol.y - origin.y, ol.z - origin.z)
		if (dist <= ROCKET_CREW_RADIUS) {
			crewIds.push(other.id)
		}
	}

	const destKey = `world.planet.${targetPlanetId}`
	countdownActivePilots.add(player.id)

	const notifyCrew = (msg: {
		translate: string
		with?: { rawtext: { translate?: string; text?: string }[] }
	}): void => {
		if (player.isValid) {
			player.sendMessage(msg)
		}
		for (const id of crewIds) {
			const mate = world.getAllPlayers().find((p) => p.isValid && p.id === id)
			mate?.sendMessage(msg)
		}
	}

	const steps = [3, 2, 1]
	steps.forEach((sec, idx) => {
		system.runTimeout(() => {
			if (!player.isValid || !getRiddenRocket(player)) {
				countdownActivePilots.delete(player.id)
				return
			}
			player.playSound("note.pling")
			notifyCrew({
				translate: "world.msg.countdown",
				with: { rawtext: [{ translate: destKey }, { text: String(sec) }] },
			})
		}, idx * 15)
	})

	system.runTimeout(() => {
		countdownActivePilots.delete(player.id)
		if (!player.isValid || !getRiddenRocket(player)) {
			return
		}
		const v = ecs.get(entityId, Vehicle)
		if (v) {
			v.ridingRocket = true
			v.launching = true
			v.targetPlanetId = targetPlanetId
			v.launchCeilingY = player.location.y + ROCKET_ASCENT_BLOCKS
		}
		if (crewIds.length > 0) {
			rocketCrewByPilot.set(player.id, crewIds)
		}
		player.playSound("firework.launch")
		notifyCrew({
			translate: "world.msg.liftoff",
			with: { rawtext: [{ translate: destKey }] },
		})
	}, 45)
	return true
}

function triggerRocketDestinationMenu(player: Player): void {
	if (!getRiddenRocket(player)) {
		player.sendMessage({ translate: "world.msg.board_first" })
		return
	}
	openRocketDestinationMenu(player, remoteDeps).catch((err: unknown) => {
		if (player.isValid) {
			player.sendMessage(
				`[world] ERROR opening Rocket menu: ${formatError(err)}`,
			)
		}
	})
}

function handleFlightComputerUse(player: Player): void {
	const entityId = ensurePlayerEntity(player)

	if (registry.isOrbitDimension(player.dimension.id)) {
		const tel = ecs.get(entityId, Telemetry)
		if (tel?.targetedPlanetId && tel.targetedGeo) {
			ecs.set(entityId, FlightIntent, {
				targetPlanetId: tel.targetedPlanetId,
				landingGeo: tel.targetedGeo,
			})
			return
		}

		// Not aiming at a planet: gentle orbital thruster pulse along view direction.
		const dir = player.getViewDirection()
		const loc = player.location
		player.teleport(
			{
				x: loc.x + dir.x * ORBIT_NUDGE_DISTANCE,
				y: loc.y + dir.y * ORBIT_NUDGE_DISTANCE,
				z: loc.z + dir.z * ORBIT_NUDGE_DISTANCE,
			},
			{ dimension: player.dimension },
		)
		return
	}

	triggerRocketDestinationMenu(player)
}

function queueIntent(
	origin: CustomCommandOrigin,
	intent: FlightIntentComponent,
	statusMsg: string,
): CustomCommandResult {
	const player = requirePlayer(origin)
	if (!player) {
		return {
			status: CustomCommandStatus.Failure,
			message: "Run this command as a player.",
		}
	}

	system.run(() => {
		if (!player.isValid) {
			return
		}
		const entityId = ensurePlayerEntity(player)
		ecs.set(entityId, FlightIntent, intent)
	})

	return {
		status: CustomCommandStatus.Success,
		message: statusMsg,
	}
}

function handleDiag(origin: CustomCommandOrigin): CustomCommandResult {
	const player = requirePlayer(origin)
	if (!player) {
		return {
			status: CustomCommandStatus.Failure,
			message: "Run this command as a player.",
		}
	}

	system.run(() => {
		if (!player.isValid) {
			return
		}
		const entityId = ensurePlayerEntity(player)
		const body = ecs.get(entityId, BodyState)
		const atmo = ecs.get(entityId, Atmosphere)
		const vehicle = ecs.get(entityId, Vehicle)
		const loc = player.location

		let rocketState = "no"
		if (vehicle?.ridingRocket) {
			rocketState = vehicle.launching ? "launching" : "boarded"
		}

		const lines = [
			`[world] ECS diag`,
			`  dim: ${player.dimension.id} (${loc.x.toFixed(1)}, ${loc.y.toFixed(1)}, ${loc.z.toFixed(1)})`,
			`  ecs: mode=${body?.mode ?? "?"} planet=${body?.planetId ?? "none"} geo=(${body?.lastGeo.lat.toFixed(1)}, ${body?.lastGeo.lon.toFixed(1)}) O2=${Math.round(atmo?.oxygen ?? 0)}% suit=${atmo?.hasSuit ? "yes" : "no"} rocket=${rocketState}`,
		]

		const orbitDim = resolveDimension(registry.orbit.dimensionId)
		lines.push(
			`  ${registry.orbit.dimensionId}: ${orbitDim.dimension ? "OK" : `ERR (${orbitDim.error ?? "unknown"})`}`,
		)
		for (const p of registry.all()) {
			const resolved = resolveDimension(p.dimensionId)
			const orbitCount = orbitDim.dimension
				? orbitDim.dimension.getEntities({ type: p.orbit.entityId }).length
				: 0
			lines.push(
				`  planet[${p.id}]: dim=${resolved.dimension ? "OK" : "ERR"} orbitEntities=${orbitCount} g=${p.gravity}`,
			)
		}

		player.sendMessage(lines.join("\n"))
	})

	return {
		status: CustomCommandStatus.Success,
		message: "Diagnostics printed to chat.",
	}
}

function deployRocketForPlayer(player: Player): void {
	if (registry.isOrbitDimension(player.dimension.id)) {
		player.sendMessage("[world] Cannot deploy a ground rocket in Orbit.")
		return
	}
	const loc = player.location
	const dir = player.getViewDirection()
	const spawnPos: Vector3 = {
		x: loc.x + dir.x * 3,
		y: loc.y,
		z: loc.z + dir.z * 3,
	}
	try {
		player.dimension.spawnEntity(ROCKET_ENTITY_ID, spawnPos)
		player.sendMessage({ translate: "world.msg.rocket_deployed" })
	} catch (err) {
		player.sendMessage(`[world] ERROR deploying rocket: ${formatError(err)}`)
	}
}

function grantSpaceKitToPlayer(player: Player): void {
	const inv = player.getComponent("minecraft:inventory")
	const container = inv?.container
	if (!container) {
		player.sendMessage("[world] ERROR: player inventory unavailable.")
		return
	}
	container.addItem(new ItemStack(ROCKET_PLACER_ITEM_ID, 1))
	container.addItem(new ItemStack(FLIGHT_COMPUTER_ITEM_ID, 1))
	container.addItem(new ItemStack(SPACE_HELMET_ITEM_ID, 1))
	container.addItem(new ItemStack(SPACE_REMOTE_ITEM_ID, 1))
	grantRealMapsToPlayer(player)
	player.sendMessage({ translate: "world.msg.kit_granted" })
}

function grantRealMapsToPlayer(player: Player): void {
	try {
		world.structureManager.place(
			EARTH_ATLAS_STRUCTURE_ID,
			player.dimension,
			player.location,
			{ includeBlocks: false, includeEntities: true },
		)
	} catch (err) {
		player.sendMessage(
			`[world] Earth Atlas structure warning: ${formatError(err)}`,
		)
	}
	try {
		player.runCommand("give @s empty_map 1 2")
	} catch {
		// Best-effort locator map grant.
	}
	player.sendMessage({ translate: "world.msg.maps_granted" })
}

function grantM8GadgetsToPlayer(player: Player): void {
	const inv = player.getComponent("minecraft:inventory")
	const container = inv?.container
	if (!container) {
		return
	}
	container.addItem(new ItemStack(JETPACK_ITEM_ID, 1))
	container.addItem(new ItemStack(ROVER_PLACER_ITEM_ID, 1))
	container.addItem(new ItemStack(MINING_LASER_ITEM_ID, 1))
	container.addItem(new ItemStack(OXYGEN_GENERATOR_BLOCK_ID, 2))
	container.addItem(new ItemStack(DOG_WHISTLE_ITEM_ID, 1))
	container.addItem(new ItemStack(GRAVITY_SWORD_ITEM_ID, 1))
	container.addItem(new ItemStack("minecraft:emerald", 16))
	player.playSound("random.levelup")
}

function defaultLandingIntent(
	planetId: string,
	geo?: { lat: number; lon: number },
): FlightIntentComponent {
	if (geo) {
		return { targetPlanetId: planetId, landingGeo: geo }
	}
	if (planetId === "earth") {
		return { targetPlanetId: planetId }
	}
	// Non-Earth planets have bases/stations anchored at (0, 0).
	return { targetPlanetId: planetId, landingGeo: { lat: 0, lon: 0 } }
}

const remoteDeps: SpaceRemoteDeps = {
	planets: registry.all(),
	landmarks: featuredLandmarks,
	goOrbit: (player) => {
		const entityId = ensurePlayerEntity(player)
		ecs.set(entityId, FlightIntent, { forceOrbit: true })
	},
	landOnPlanet: (player, planetId, geo) => {
		const entityId = ensurePlayerEntity(player)
		ecs.set(entityId, FlightIntent, defaultLandingIntent(planetId, geo))
	},
	gotoLandmark: (player, landmarkId) => {
		const lm = landmarksById.get(landmarkId)
		if (!lm) {
			player.sendMessage(`[world] Unknown landmark: ${landmarkId}`)
			return
		}
		const entityId = ensurePlayerEntity(player)
		ecs.set(entityId, FlightIntent, {
			targetPlanetId: lm.planetId,
			landingGeo: { lat: lm.lat, lon: lm.lon },
		})
	},
	deployRocket: deployRocketForPlayer,
	launchRocketTo: (player, targetPlanetId) => {
		startRocketLaunchTo(player, targetPlanetId)
	},
	grantSpaceKit: grantSpaceKitToPlayer,
	grantMaps: grantRealMapsToPlayer,
	grantM8GadgetsPack: grantM8GadgetsToPlayer,
	toggleGameMode: (player) => {
		const next =
			player.getGameMode() === GameMode.Creative
				? GameMode.Survival
				: GameMode.Creative
		player.setGameMode(next)
		player.sendMessage({
			translate:
				next === GameMode.Creative
					? "world.msg.mode_creative"
					: "world.msg.mode_survival",
		})
	},
	teleportToFriend: (player, target) => {
		carrySpaceDogOnTeleport(player, target.dimension, target.location)
		player.teleport(target.location, { dimension: target.dimension })
		player.sendMessage({
			translate: "world.msg.friend_tp",
			with: [target.name],
		})
	},
	startHideAndSeek: (player) => {
		const nearest =
			player.dimension.id === "minecraft:overworld"
				? findNearestCities(
						player.location.x,
						player.location.z,
						earthCityIndex,
						1,
					)[0]?.id
				: undefined
		const cityId = nearest ?? "moscow"
		startCityHideAndSeek(player, cityId, (p, id) =>
			remoteDeps.gotoLandmark(p, id),
		)
	},
	startPeakRace: (kind) => {
		startPeakRace(kind, registry, landmarksById, (p, planetId, geo) =>
			remoteDeps.landOnPlanet(p, planetId, geo),
		)
	},
	dropMeteorite: (player) => {
		triggerMeteoriteDropNear(player, registry, earthCityIndex, true)
	},
	stopMinigame: () => {
		stopActiveMinigame(true)
	},
	summonTitan: (player) => {
		summonMartianTitan(player)
	},
	callSpaceDog: (player) => {
		summonOrCallSpaceDog(player, allDimensionIds)
	},
	getStatus: (player) => {
		const entityId = ensurePlayerEntity(player)
		const body = ecs.get(entityId, BodyState)
		const atmo = ecs.get(entityId, Atmosphere)
		const vehicle = ecs.get(entityId, Vehicle)
		const planet = registry.getByDimension(player.dimension.id)
		const loc = player.location
		const counts = getExplorerCounts(player)
		let planetId = "earth"
		if (planet) {
			planetId = planet.id
		} else if (registry.isOrbitDimension(player.dimension.id)) {
			planetId = "orbit"
		}
		return {
			planetId,
			gravityLabel: planet ? `${planet.gravity}g` : "0g",
			geoLabel: body
				? `${body.lastGeo.lat.toFixed(1)}, ${body.lastGeo.lon.toFixed(1)}`
				: "n/a",
			altitudeY: Math.round(loc.y),
			oxygenPercent: Math.round(atmo?.oxygen ?? 100),
			hasSuit: Boolean(atmo?.hasSuit),
			inOxygenZone: Boolean(atmo?.inOxygenZone),
			ridingRocket: Boolean(vehicle?.ridingRocket),
			discoveredCities: counts.cities,
			discoveredPlanets: counts.planets,
			totalPlanets: registry.all().length,
			titleKey: counts.titleKey,
		}
	},
}

function triggerSpaceRemote(player: Player): void {
	openSpaceRemoteMenu(player, remoteDeps).catch((err: unknown) => {
		if (player.isValid) {
			player.sendMessage(
				`[world] ERROR opening Space Remote: ${formatError(err)}`,
			)
		}
	})
}

function isHoldingWorldMap(player: Player): boolean {
	const equippable = player.getComponent(EntityEquippableComponent.componentId)
	if (!(equippable instanceof EntityEquippableComponent)) {
		return false
	}
	return (
		equippable.getEquipment(EquipmentSlot.Mainhand)?.typeId ===
			FILLED_MAP_ITEM_ID ||
		equippable.getEquipment(EquipmentSlot.Offhand)?.typeId ===
			FILLED_MAP_ITEM_ID
	)
}

function handleKit(origin: CustomCommandOrigin): CustomCommandResult {
	const player = requirePlayer(origin)
	if (!player) {
		return {
			status: CustomCommandStatus.Failure,
			message: "Run this command as a player.",
		}
	}

	system.run(() => {
		if (player.isValid) {
			grantSpaceKitToPlayer(player)
		}
	})

	return {
		status: CustomCommandStatus.Success,
		message: "Granting space kit...",
	}
}

function handleLaunch(origin: CustomCommandOrigin): CustomCommandResult {
	const player = requirePlayer(origin)
	if (!player) {
		return {
			status: CustomCommandStatus.Failure,
			message: "Run this command as a player.",
		}
	}

	system.run(() => {
		if (player.isValid) {
			triggerRocketDestinationMenu(player)
		}
	})

	return {
		status: CustomCommandStatus.Success,
		message: "Processing launch sequence...",
	}
}

function handleLand(
	origin: CustomCommandOrigin,
	planetIdRaw: unknown,
	latRaw: unknown,
	lonRaw: unknown,
): CustomCommandResult {
	const player = requirePlayer(origin)
	if (!player) {
		return {
			status: CustomCommandStatus.Failure,
			message: "Run this command as a player.",
		}
	}

	const planetId = typeof planetIdRaw === "string" ? planetIdRaw.trim() : ""
	const target = registry.getById(planetId)
	if (!target) {
		const valid = registry
			.all()
			.map((p) => p.id)
			.join(", ")
		return {
			status: CustomCommandStatus.Failure,
			message: `Unknown planet "${planetId}". Available: ${valid}`,
		}
	}

	const hasLat = latRaw !== undefined
	const hasLon = lonRaw !== undefined
	if (hasLat !== hasLon) {
		return {
			status: CustomCommandStatus.Failure,
			message: "Provide both lat and lon, or omit both.",
		}
	}

	let intent: FlightIntentComponent = defaultLandingIntent(target.id)
	if (hasLat && hasLon) {
		if (
			typeof latRaw !== "number" ||
			typeof lonRaw !== "number" ||
			!Number.isFinite(latRaw) ||
			!Number.isFinite(lonRaw) ||
			latRaw < -90 ||
			latRaw > 90 ||
			lonRaw < -180 ||
			lonRaw > 180
		) {
			return {
				status: CustomCommandStatus.Failure,
				message:
					"Invalid coordinates: lat must be in [-90, 90] and lon in [-180, 180].",
			}
		}
		intent = {
			targetPlanetId: target.id,
			landingGeo: { lat: latRaw, lon: lonRaw },
		}
	}

	return queueIntent(origin, intent, `Landing on ${target.id}...`)
}

function handleGoto(
	origin: CustomCommandOrigin,
	landmarkIdRaw: unknown,
): CustomCommandResult {
	const player = requirePlayer(origin)
	if (!player) {
		return {
			status: CustomCommandStatus.Failure,
			message: "Run this command as a player.",
		}
	}

	const key =
		typeof landmarkIdRaw === "string" ? landmarkIdRaw.trim().toLowerCase() : ""
	const lm = landmarksById.get(key)
	if (!lm) {
		const valid = [...landmarksById.keys()].join(", ")
		return {
			status: CustomCommandStatus.Failure,
			message: `Unknown landmark "${key}". Available: ${valid}`,
		}
	}

	return queueIntent(
		origin,
		{
			targetPlanetId: lm.planetId,
			landingGeo: { lat: lm.lat, lon: lm.lon },
		},
		`Traveling to ${lm.name}...`,
	)
}

function handleCam(origin: CustomCommandOrigin): CustomCommandResult {
	const player = requirePlayer(origin)
	if (!player) {
		return {
			status: CustomCommandStatus.Failure,
			message: "Run this command as a player.",
		}
	}

	system.run(() => {
		if (!player.isValid) {
			return
		}
		try {
			if (orbitalCameraActive.has(player.id)) {
				player.camera.clear()
				orbitalCameraActive.delete(player.id)
				player.sendMessage("[world] Camera reset to default.")
				return
			}

			const loc = player.location
			player.camera.setCamera("minecraft:free", {
				location: { x: loc.x, y: loc.y + 12, z: loc.z - 12 },
				facingLocation: { x: loc.x, y: loc.y + 1, z: loc.z },
				easeOptions: {
					easeTime: 0.8,
					easeType: EasingType.InOutQuad,
				},
			})
			orbitalCameraActive.add(player.id)
			player.sendMessage(
				"[world] Free camera active (run /world:cam again to reset).",
			)
		} catch (err) {
			player.sendMessage(`[world] Camera ERROR: ${formatError(err)}`)
		}
	})

	return {
		status: CustomCommandStatus.Success,
		message: "Toggling camera...",
	}
}

world.afterEvents.itemUse.subscribe((event) => {
	const player = event.source
	if (!player.isValid) {
		return
	}

	const itemId = event.itemStack.typeId
	if (itemId === ROCKET_PLACER_ITEM_ID) {
		deployRocketForPlayer(player)
		return
	}

	if (itemId === FLIGHT_COMPUTER_ITEM_ID) {
		handleFlightComputerUse(player)
		return
	}

	if (itemId === SPACE_REMOTE_ITEM_ID) {
		triggerSpaceRemote(player)
		return
	}

	if (itemId === MINING_LASER_ITEM_ID) {
		fireMiningLaser(player)
		return
	}

	if (itemId === DOG_WHISTLE_ITEM_ID) {
		summonOrCallSpaceDog(player, allDimensionIds)
		return
	}

	if (itemId === ROVER_PLACER_ITEM_ID) {
		deployRoverForPlayer(player)
	}
})

world.afterEvents.playerPlaceBlock.subscribe((event) => {
	if (
		event.block.typeId === OXYGEN_GENERATOR_BLOCK_ID &&
		event.player.isValid
	) {
		registerOxygenGenerator(event.player, event.block)
	}
})

world.afterEvents.playerBreakBlock.subscribe((event) => {
	if (event.brokenBlockPermutation.type.id === OXYGEN_GENERATOR_BLOCK_ID) {
		unregisterOxygenGenerator(
			event.player,
			event.dimension.id,
			event.block.location,
		)
	}
})

world.afterEvents.entityHitEntity.subscribe((event) => {
	if (event.damagingEntity instanceof Player && event.damagingEntity.isValid) {
		handleGravitySwordHit(event.damagingEntity, event.hitEntity)
	}
})

world.afterEvents.playerInteractWithEntity.subscribe((event) => {
	if (!event.player.isValid || !event.target.isValid) {
		return
	}
	if (event.target.typeId === SPACE_DOG_ENTITY_ID) {
		handleSpaceDogInteract(event.player, event.target)
		return
	}
	if (event.target.typeId === CITY_MERCHANT_ENTITY_ID) {
		openCityMerchantMenu(event.player, event.target).catch((err: unknown) => {
			if (event.player.isValid) {
				event.player.sendMessage(
					`[world] Merchant UI error: ${formatError(err)}`,
				)
			}
		})
	}
})

world.afterEvents.entityDie.subscribe((event) => {
	handleBossDeath(event.deadEntity)
})

world.afterEvents.playerSpawn.subscribe((event) => {
	const player = event.player
	if (!player.isValid) {
		return
	}
	syncExplorerNametag(player)
	if (!event.initialSpawn) {
		return
	}
	const inv = player.getComponent("minecraft:inventory")
	const container = inv?.container
	if (!container) {
		return
	}

	const hasItem = (typeId: string): boolean => {
		for (let i = 0; i < container.size; i += 1) {
			if (container.getItem(i)?.typeId === typeId) {
				return true
			}
		}
		return false
	}

	if (!player.getDynamicProperty(REMOTE_GRANTED_PROP)) {
		if (!hasItem(SPACE_REMOTE_ITEM_ID)) {
			container.addItem(new ItemStack(SPACE_REMOTE_ITEM_ID, 1))
			player.sendMessage({ translate: "world.msg.welcome" })
		}
		player.setDynamicProperty(REMOTE_GRANTED_PROP, true)
	}

	if (!player.getDynamicProperty(ATLAS_GRANTED_PROP)) {
		player.setDynamicProperty(ATLAS_GRANTED_PROP, true)
		system.runTimeout(() => {
			if (player.isValid) {
				grantRealMapsToPlayer(player)
			}
		}, 12)
	}
})

// Multiblock launchpad: Iron Block center + 4 Redstone Blocks (N/S/E/W) -> interact to assemble rocket!
world.afterEvents.playerInteractWithBlock.subscribe((event) => {
	const block = event.block
	if (block.typeId !== "minecraft:iron_block") {
		return
	}
	const player = event.player
	if (!player.isValid || registry.isOrbitDimension(player.dimension.id)) {
		return
	}
	const loc = block.location
	const dim = block.dimension
	const arms = [
		dim.getBlock({ x: loc.x + 1, y: loc.y, z: loc.z }),
		dim.getBlock({ x: loc.x - 1, y: loc.y, z: loc.z }),
		dim.getBlock({ x: loc.x, y: loc.y, z: loc.z + 1 }),
		dim.getBlock({ x: loc.x, y: loc.y, z: loc.z - 1 }),
	]
	if (!arms.every((b) => b?.typeId === "minecraft:redstone_block")) {
		return
	}
	const spawnPos: Vector3 = { x: loc.x + 0.5, y: loc.y + 1, z: loc.z + 0.5 }
	const existing = dim.getEntities({
		type: ROCKET_ENTITY_ID,
		location: spawnPos,
		maxDistance: 3,
	})
	if (existing.length > 0) {
		return
	}
	try {
		dim.spawnEntity(ROCKET_ENTITY_ID, spawnPos)
		player.playSound("random.levelup")
		player.sendMessage({ translate: "world.msg.launchpad_built" })
	} catch (err) {
		player.sendMessage(`[world] ERROR assembling rocket: ${formatError(err)}`)
	}
})

world.afterEvents.playerLeave.subscribe((event) => {
	const entityId = playerToEntity.get(event.playerId)
	if (entityId !== undefined) {
		ecs.destroyEntity(entityId)
		playerToEntity.delete(event.playerId)
		entityToPlayerId.delete(entityId)
	}
	orbitalCameraActive.delete(event.playerId)
	rocketCrewByPilot.delete(event.playerId)
	countdownActivePilots.delete(event.playerId)
	clearGadgetCooldown(event.playerId)
})

system.runInterval(() => {
	for (const player of world.getAllPlayers()) {
		if (!player.isValid) {
			continue
		}
		const entityId = ensurePlayerEntity(player)
		const loc = player.location
		ecs.set(entityId, Location, {
			dimensionId: player.dimension.id,
			pos: { x: loc.x, y: loc.y, z: loc.z },
		})

		const head = player.getHeadLocation()
		const viewDir = player.getViewDirection()
		ecs.set(entityId, View, {
			eyePos: { x: head.x, y: head.y, z: head.z },
			dir: { x: viewDir.x, y: viewDir.y, z: viewDir.z },
		})

		const vehicle = ecs.get(entityId, Vehicle)
		if (vehicle) {
			vehicle.ridingRocket = getRiddenRocket(player) !== undefined
		}

		const atmo = ecs.get(entityId, Atmosphere)
		if (atmo) {
			atmo.hasSuit = isWearingSpaceHelmet(player)
			atmo.inOxygenZone = isPlayerInOxygenDome(player)
		}
	}

	tickJetpacks()
	ecs.tick(TICK_DT_SECONDS)

	for (let i = 0; i < effects.length; i += 1) {
		const next = effects[i]
		if (next) {
			executeEffect(next)
		}
	}
	effects.length = 0
}, TICK_INTERVAL)

system.runInterval(() => {
	tickPlanetaryMobSpawner()
}, MOB_SPAWN_INTERVAL)

system.runInterval(() => {
	tickCityLifeAndDiscoveries(registry, earthCityIndex)
	tickOxygenDomeVisuals()
	tickMartianTitanBoss()
}, CITY_LIFE_INTERVAL)

system.runInterval(() => {
	tickSpaceDogs(allDimensionIds)
}, PET_FOLLOW_INTERVAL)

system.runInterval(() => {
	tickScheduledMeteorite(registry, earthCityIndex)
}, METEOR_DROP_INTERVAL)

system.runInterval(() => {
	tickMinigames()
	for (const player of world.getAllPlayers()) {
		if (
			!player.isValid ||
			player.dimension.id !== "minecraft:overworld" ||
			isMinigameActiveForPlayer(player.id) ||
			!isHoldingWorldMap(player)
		) {
			continue
		}
		const entityId = ensurePlayerEntity(player)
		const body = ecs.get(entityId, BodyState)
		const geoText = body
			? formatGeoCompact(body.lastGeo.lat, body.lastGeo.lon)
			: "0°N 0°E"
		const nearest = findNearestCities(
			player.location.x,
			player.location.z,
			earthCityIndex,
			1,
		)[0]
		if (nearest) {
			player.onScreenDisplay.setActionBar({
				translate: "world.map.hud",
				with: {
					rawtext: [
						{ text: geoText },
						{ translate: `world.place.${nearest.id}` },
						{
							rawtext: [
								{ text: `${nearest.distance}m ` },
								{ translate: `world.dir.${nearest.dirCode}` },
							],
						},
					],
				},
			})
		}
	}
}, MAP_HUD_INTERVAL)

system.beforeEvents.startup.subscribe((event) => {
	const registryCmd = event.customCommandRegistry

	registryCmd.registerCommand(
		{
			name: "world:diag",
			description: "Inspect ECS state, custom dimensions, and orbit entities",
			permissionLevel: CommandPermissionLevel.Any,
			cheatsRequired: false,
		},
		handleDiag,
	)

	registryCmd.registerCommand(
		{
			name: "world:kit",
			description:
				"Grant Rocket, Flight Computer, Space Suit Helmet, and Navigation Remote",
			permissionLevel: CommandPermissionLevel.Any,
			cheatsRequired: false,
		},
		handleKit,
	)

	registryCmd.registerCommand(
		{
			name: "world:launch",
			description: "Ignite boarded rocket to ascend to Orbit",
			permissionLevel: CommandPermissionLevel.Any,
			cheatsRequired: false,
		},
		handleLaunch,
	)

	registryCmd.registerCommand(
		{
			name: "world:land",
			description: "Land on a planet at optional (lat, lon) coordinates",
			permissionLevel: CommandPermissionLevel.Any,
			cheatsRequired: false,
			mandatoryParameters: [
				{ name: "planet", type: CustomCommandParamType.String },
			],
			optionalParameters: [
				{ name: "lat", type: CustomCommandParamType.Float },
				{ name: "lon", type: CustomCommandParamType.Float },
			],
		},
		handleLand,
	)

	registryCmd.registerCommand(
		{
			name: "world:orbit",
			description: "Enter world:orbit via ECS transition",
			permissionLevel: CommandPermissionLevel.Any,
			cheatsRequired: false,
		},
		(origin) =>
			queueIntent(origin, { forceOrbit: true }, "Entering orbit via ECS..."),
	)

	for (const planet of registry.all()) {
		const planetId = planet.id
		const label = planetId.charAt(0).toUpperCase() + planetId.slice(1)
		registryCmd.registerCommand(
			{
				name: `world:${planetId}`,
				description: `Land on ${label} via ECS transition`,
				permissionLevel: CommandPermissionLevel.Any,
				cheatsRequired: false,
			},
			(origin) =>
				queueIntent(
					origin,
					defaultLandingIntent(planetId),
					`Landing on ${label} via ECS...`,
				),
		)
	}

	registryCmd.registerCommand(
		{
			name: "world:remote",
			description: "Open the Space Navigation Remote UI",
			permissionLevel: CommandPermissionLevel.Any,
			cheatsRequired: false,
		},
		(origin) => {
			const player = requirePlayer(origin)
			if (!player) {
				return {
					status: CustomCommandStatus.Failure,
					message: "Run this command as a player.",
				}
			}
			system.run(() => {
				if (player.isValid) {
					triggerSpaceRemote(player)
				}
			})
			return {
				status: CustomCommandStatus.Success,
				message: "Opening Space Navigation Remote...",
			}
		},
	)

	registryCmd.registerCommand(
		{
			name: "world:goto",
			description:
				"Travel to a city or landmark by ID (e.g. moscow, paris, everest)",
			permissionLevel: CommandPermissionLevel.Any,
			cheatsRequired: false,
			mandatoryParameters: [
				{ name: "landmark", type: CustomCommandParamType.String },
			],
		},
		handleGoto,
	)

	registryCmd.registerCommand(
		{
			name: "world:cam",
			description: "Toggle scripted minecraft:free camera test",
			permissionLevel: CommandPermissionLevel.Any,
			cheatsRequired: false,
		},
		handleCam,
	)

	registryCmd.registerCommand(
		{
			name: "world:meteor",
			description:
				"Drop a supply meteorite safely nearby (>45 blocks from bases)",
			permissionLevel: CommandPermissionLevel.Any,
			cheatsRequired: false,
		},
		(origin) => {
			const player = requirePlayer(origin)
			if (!player) {
				return {
					status: CustomCommandStatus.Failure,
					message: "Run this command as a player.",
				}
			}
			system.run(() => {
				if (player.isValid) {
					triggerMeteoriteDropNear(player, registry, earthCityIndex, true)
				}
			})
			return {
				status: CustomCommandStatus.Success,
				message: "Scanning for safe meteorite landing zone...",
			}
		},
	)

	registryCmd.registerCommand(
		{
			name: "world:dog",
			description: "Summon or call your Space Dog companion",
			permissionLevel: CommandPermissionLevel.Any,
			cheatsRequired: false,
		},
		(origin) => {
			const player = requirePlayer(origin)
			if (!player) {
				return {
					status: CustomCommandStatus.Failure,
					message: "Run this command as a player.",
				}
			}
			system.run(() => {
				if (player.isValid) {
					summonOrCallSpaceDog(player, allDimensionIds)
				}
			})
			return {
				status: CustomCommandStatus.Success,
				message: "Calling Space Dog...",
			}
		},
	)

	registryCmd.registerCommand(
		{
			name: "world:map",
			description: "Grant the real Earth Atlas map and a vanilla Locator Map",
			permissionLevel: CommandPermissionLevel.Any,
			cheatsRequired: false,
		},
		(origin) => {
			const player = requirePlayer(origin)
			if (!player) {
				return {
					status: CustomCommandStatus.Failure,
					message: "Run this command as a player.",
				}
			}
			system.run(() => {
				if (player.isValid) {
					grantRealMapsToPlayer(player)
				}
			})
			return {
				status: CustomCommandStatus.Success,
				message: "Granting Earth Atlas + Locator Map...",
			}
		},
	)

	registryCmd.registerCommand(
		{
			name: "world:boss",
			description: "Summon the Martian Titan boss on Mars",
			permissionLevel: CommandPermissionLevel.Any,
			cheatsRequired: false,
		},
		(origin) => {
			const player = requirePlayer(origin)
			if (!player) {
				return {
					status: CustomCommandStatus.Failure,
					message: "Run this command as a player.",
				}
			}
			system.run(() => {
				if (player.isValid) {
					summonMartianTitan(player)
				}
			})
			return {
				status: CustomCommandStatus.Success,
				message: "Awakening Martian Titan...",
			}
		},
	)
})
