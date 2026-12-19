import {
	CommandPermissionLevel,
	type CustomCommandOrigin,
	type CustomCommandResult,
	CustomCommandStatus,
	type Dimension,
	EasingType,
	Player,
	system,
	type Vector3,
	world,
} from "@minecraft/server"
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
} from "../core/components.ts"
import { EcsWorld, type EntityId } from "../core/ecs.ts"
import { PlanetRegistry } from "../core/planet-registry.ts"
import { createPhysicsSystem, createTransitionSystem } from "../core/systems.ts"
import type { PlanetsConfig } from "../core/types.ts"

const TICK_INTERVAL = 2 // 10 Hz (0.1s per tick)
const TICK_DT_SECONDS = TICK_INTERVAL / 20
const PAD_RADIUS = 2
const MAX_CHUNK_WAIT_TICKS = 40

const registry = new PlanetRegistry(rawPlanetsConfig as PlanetsConfig)
const effects: EngineEffect[] = []
const ecs = new EcsWorld()
ecs.addSystem(createTransitionSystem(registry, effects))
ecs.addSystem(createPhysicsSystem(registry, effects))

const playerToEntity = new Map<string, EntityId>()
const entityToPlayerId = new Map<EntityId, string>()
const orbitalCameraActive = new Set<string>()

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

function applyOrbitFog(player: Player, enabled: boolean): void {
	const { fogId, fogUserId } = registry.orbit
	try {
		player.runCommand(`fog @s remove ${fogUserId}`)
		if (enabled) {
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
		if (!player.isValid) {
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
		case "set-orbit-fog":
			applyOrbitFog(player, effect.enabled)
			return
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
			player.onScreenDisplay.setActionBar(
				effect.suffocating
					? "[world] NO OXYGEN - equip space suit!"
					: `[world] Oxygen: ${Math.round(effect.oxygen)}%`,
			)
			return
		case "teleport": {
			const { dimension, error } = resolveDimension(effect.dimensionId)
			if (!dimension) {
				player.sendMessage(
					`[world] ERROR: failed to resolve ${effect.dimensionId}: ${error ?? "unknown error"}`,
				)
				return
			}
			if (effect.fade) {
				player.camera.fade({
					fadeColor: { red: 0, green: 0, blue: 0 },
					fadeTime: { fadeInTime: 0.25, holdTime: 0.3, fadeOutTime: 0.4 },
				})
			}

			const isOrbit = registry.isOrbitDimension(effect.dimensionId)
			const targetPos = isOrbit ? registry.orbit.spawn : effect.pos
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
		const loc = player.location

		const lines = [
			`[world] ECS diag`,
			`  dim: ${player.dimension.id} (${loc.x.toFixed(1)}, ${loc.y.toFixed(1)}, ${loc.z.toFixed(1)})`,
			`  ecs: mode=${body?.mode ?? "?"} planet=${body?.planetId ?? "none"} geo=(${body?.lastGeo.lat.toFixed(1)}, ${body?.lastGeo.lon.toFixed(1)}) O2=${Math.round(atmo?.oxygen ?? 0)}%`,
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
