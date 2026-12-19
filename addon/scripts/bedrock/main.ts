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

const TICK_INTERVAL = 2 // 10 Hz (0.1s per tick)
const TICK_DT_SECONDS = TICK_INTERVAL / 20
const PAD_RADIUS = 2
const MAX_CHUNK_WAIT_TICKS = 40

const ROCKET_ENTITY_ID = "world:rocket"
const ROCKET_PLACER_ITEM_ID = "world:rocket_placer"
const FLIGHT_COMPUTER_ITEM_ID = "world:flight_computer"
const SPACE_HELMET_ITEM_ID = "world:space_helmet"
const ORBIT_NUDGE_DISTANCE = 8

const registry = new PlanetRegistry(rawPlanetsConfig as PlanetsConfig)
const landmarksById = new Map<string, LandmarkDefinition>(
	(rawLandmarksConfig as LandmarksConfig).landmarks.map((lm) => [lm.id, lm]),
)
const effects: EngineEffect[] = []
const ecs = new EcsWorld()
ecs.addSystem(createFlightSystem(registry, effects))
ecs.addSystem(createTransitionSystem(registry, effects))
ecs.addSystem(createPhysicsSystem(registry, effects))

const playerToEntity = new Map<string, EntityId>()
const entityToPlayerId = new Map<EntityId, string>()
const orbitalCameraActive = new Set<string>()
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
		suffocating: false,
		suffocationTickAccum: 0,
	})
	ecs.set(entityId, Vehicle, {
		ridingRocket: false,
		launching: false,
		thrustSpeed: 0,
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

function ensureOrbitPlanetsSpawned(player: Player, dimension: Dimension): void {
	for (const planet of registry.all()) {
		const { entityId, center } = planet.orbit
		if (dimension.getEntities({ type: entityId }).length > 0) {
			continue
		}
		try {
			dimension.spawnEntity(entityId, center)
		} catch (err) {
			player.sendMessage(
				`[world] ERROR spawning ${entityId}: ${formatError(err)}`,
			)
		}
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
		if (!forcePad) {
			const topBlock = dimension.getTopmostBlock({ x: padX, z: padZ })
			if (topBlock) {
				player.teleport(
					{ x: padX + 0.5, y: topBlock.location.y + 1.5, z: padZ + 0.5 },
					{ dimension },
				)
				onReady?.()
				return
			}
		}

		for (let dx = -PAD_RADIUS; dx <= PAD_RADIUS; dx += 1) {
			for (let dz = -PAD_RADIUS; dz <= PAD_RADIUS; dz += 1) {
				dimension
					.getBlock({ x: padX + dx, y: padY, z: padZ + dz })
					?.setType(fallbackBlockId)
			}
		}
		player.teleport(
			{ x: padX + 0.5, y: padY + 1.5, z: padZ + 0.5 },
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
		case "apply-gravity":
			player.addEffect("slow_falling", 15, {
				amplifier: 0,
				showParticles: false,
			})
			player.addEffect("jump_boost", 15, {
				amplifier: 2,
				showParticles: false,
			})
			return
		case "oxygen-alert":
			player.sendMessage(
				"[world] WARNING: No oxygen — equip Space Suit Helmet!",
			)
			return
		case "suffocation-damage":
			player.applyDamage(effect.amount, {
				cause: EntityDamageCause.suffocation,
			})
			return
		case "hud-update":
			player.onScreenDisplay.setActionBar(effect.text)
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
			player.teleport(targetPos, { dimension })
			player.sendMessage(`[world] ${effect.reason}`)

			if (isOrbit) {
				landOnSurfaceOrPad(
					player,
					dimension,
					targetPos,
					"minecraft:tinted_glass",
					true,
					() => ensureOrbitPlanetsSpawned(player, dimension),
				)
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

function startRocketLaunch(player: Player): boolean {
	const entityId = ensurePlayerEntity(player)
	const rocket = getRiddenRocket(player)
	if (!rocket) {
		player.sendMessage(
			"[world] Board a world:rocket first (use Deployable Rocket or /world:kit).",
		)
		return false
	}
	const vehicle = ecs.get(entityId, Vehicle)
	if (vehicle?.launching) {
		return true
	}
	if (vehicle) {
		vehicle.ridingRocket = true
		vehicle.launching = true
	}
	player.playSound("firework.launch")
	player.sendMessage("[world] Ignition! Ascending to orbit...")
	return true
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
			player.sendMessage(
				`[world] Landing trajectory locked: ${tel.targetedPlanetId} (${tel.targetedGeo.lat.toFixed(1)}, ${tel.targetedGeo.lon.toFixed(1)})`,
			)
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

	startRocketLaunch(player)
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

function handleKit(origin: CustomCommandOrigin): CustomCommandResult {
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
		const inv = player.getComponent("minecraft:inventory")
		const container = inv?.container
		if (!container) {
			player.sendMessage("[world] ERROR: player inventory unavailable.")
			return
		}
		container.addItem(new ItemStack(ROCKET_PLACER_ITEM_ID, 1))
		container.addItem(new ItemStack(FLIGHT_COMPUTER_ITEM_ID, 1))
		container.addItem(new ItemStack(SPACE_HELMET_ITEM_ID, 1))
		player.sendMessage(
			"[world] Granted Space Kit: Deployable Rocket, Flight Computer, Space Suit Helmet.",
		)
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
			startRocketLaunch(player)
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

	let intent: FlightIntentComponent = { targetPlanetId: target.id }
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
			player.sendMessage(
				"[world] Rocket deployed! Interact to board, then use Flight Computer or /world:launch.",
			)
		} catch (err) {
			player.sendMessage(`[world] ERROR deploying rocket: ${formatError(err)}`)
		}
		return
	}

	if (itemId === FLIGHT_COMPUTER_ITEM_ID) {
		handleFlightComputerUse(player)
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
		}
	}

	ecs.tick(TICK_DT_SECONDS)

	while (effects.length > 0) {
		const next = effects.shift()
		if (next) {
			executeEffect(next)
		}
	}
}, TICK_INTERVAL)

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
			description: "Grant Rocket, Flight Computer, and Space Suit Helmet",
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

	registryCmd.registerCommand(
		{
			name: "world:moon",
			description: "Land on Moon via ECS transition",
			permissionLevel: CommandPermissionLevel.Any,
			cheatsRequired: false,
		},
		(origin) =>
			queueIntent(
				origin,
				{ targetPlanetId: "moon" },
				"Landing on Moon via ECS...",
			),
	)

	registryCmd.registerCommand(
		{
			name: "world:mars",
			description: "Land on Mars via ECS transition",
			permissionLevel: CommandPermissionLevel.Any,
			cheatsRequired: false,
		},
		(origin) =>
			queueIntent(
				origin,
				{ targetPlanetId: "mars" },
				"Landing on Mars via ECS...",
			),
	)

	registryCmd.registerCommand(
		{
			name: "world:goto",
			description:
				"Travel to a landmark (paris, giza, newyork, tokyo, rio, sydney, moscow, everest, moon_base, mars_base)",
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
			name: "world:earth",
			description: "Land on Earth via ECS transition",
			permissionLevel: CommandPermissionLevel.Any,
			cheatsRequired: false,
		},
		(origin) =>
			queueIntent(
				origin,
				{ targetPlanetId: "earth" },
				"Landing on Earth via ECS...",
			),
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
})
