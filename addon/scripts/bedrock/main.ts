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

const ORBIT_DIM_ID = "world:orbit"
const MOON_DIM_ID = "world:moon"
const EARTH_DIM_ID = "minecraft:overworld"

const ORBIT_FOG_ID = "world:orbit_fog"
const ORBIT_FOG_USER_ID = "world_orbit"

const EARTH_ENTITY_ID = "world:planet_earth"
const MOON_ENTITY_ID = "world:planet_moon"

const EARTH_ORBIT_POS: Vector3 = { x: 0, y: 68, z: 42 }
const MOON_ORBIT_POS: Vector3 = { x: 30, y: 76, z: 22 }

const PAD_Y = 64
const PAD_RADIUS = 2
const MAX_CHUNK_WAIT_TICKS = 40

const savedEarthLocations = new Map<string, Vector3>()
const orbitalCameraActive = new Set<string>()

function requirePlayer(origin: CustomCommandOrigin): Player | null {
	const entity = origin.sourceEntity
	return entity instanceof Player ? entity : null
}

function formatError(err: unknown): string {
	return err instanceof Error ? err.message : String(err)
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

function applyOrbitFog(player: Player, enabled: boolean): void {
	try {
		if (enabled) {
			player.runCommand(`fog @s remove ${ORBIT_FOG_USER_ID}`)
			player.runCommand(`fog @s push ${ORBIT_FOG_ID} ${ORBIT_FOG_USER_ID}`)
		} else {
			player.runCommand(`fog @s remove ${ORBIT_FOG_USER_ID}`)
		}
	} catch (err) {
		player.sendMessage(`[world] Fog command warning: ${formatError(err)}`)
	}
}

function ensureOrbitPlanet(
	player: Player,
	dimension: Dimension,
	entityId: string,
	location: Vector3,
): void {
	const existing = dimension.getEntities({ type: entityId })
	if (existing.length > 0) {
		return
	}
	try {
		dimension.spawnEntity(entityId, location)
		player.sendMessage(
			`[world] Spawned ${entityId} at (${location.x}, ${location.y}, ${location.z})`,
		)
	} catch (err) {
		player.sendMessage(
			`[world] ERROR spawning ${entityId}: ${formatError(err)}`,
		)
	}
}

function buildPadAndPlacePlayer(
	player: Player,
	dimension: Dimension,
	blockTypeId: string,
	onReady?: () => void,
): void {
	let waitedTicks = 0
	const intervalId = system.runInterval(() => {
		waitedTicks += 1
		if (!player.isValid) {
			system.clearRun(intervalId)
			return
		}

		const center = dimension.getBlock({ x: 0, y: PAD_Y, z: 0 })
		if (!center) {
			if (waitedTicks >= MAX_CHUNK_WAIT_TICKS) {
				system.clearRun(intervalId)
				player.sendMessage(
					`[world] ERROR: chunk at (0, ${PAD_Y}, 0) in ${dimension.id} did not load within ${MAX_CHUNK_WAIT_TICKS} ticks`,
				)
			}
			return
		}

		system.clearRun(intervalId)
		for (let dx = -PAD_RADIUS; dx <= PAD_RADIUS; dx += 1) {
			for (let dz = -PAD_RADIUS; dz <= PAD_RADIUS; dz += 1) {
				dimension.getBlock({ x: dx, y: PAD_Y, z: dz })?.setType(blockTypeId)
			}
		}
		player.teleport(
			{ x: 0.5, y: PAD_Y + 1.5, z: 0.5 },
			{ dimension, rotation: { x: 0, y: 0 } },
		)
		player.sendMessage(
			`[world] Arrived in ${dimension.id} on ${blockTypeId} pad`,
		)
		onReady?.()
	}, 1)
}

function teleportToVoidDimension(
	player: Player,
	dimensionId: string,
	padBlockId: string,
	onReady?: (dimension: Dimension) => void,
): void {
	const { dimension, error } = resolveDimension(dimensionId)
	if (!dimension) {
		player.sendMessage(
			`[world] ERROR: failed to resolve ${dimensionId}: ${error ?? "unknown error"}`,
		)
		return
	}

	if (player.dimension.id === EARTH_DIM_ID) {
		const loc = player.location
		savedEarthLocations.set(player.id, { x: loc.x, y: loc.y, z: loc.z })
	}

	player.camera.fade({
		fadeColor: { red: 0, green: 0, blue: 0 },
		fadeTime: { fadeInTime: 0.25, holdTime: 0.3, fadeOutTime: 0.4 },
	})
	player.teleport({ x: 0.5, y: PAD_Y + 2, z: 0.5 }, { dimension })
	buildPadAndPlacePlayer(player, dimension, padBlockId, () => {
		onReady?.(dimension)
	})
}

function handleDiag(origin: CustomCommandOrigin): CustomCommandResult {
	const player = requirePlayer(origin)
	if (!player) {
		return {
			status: CustomCommandStatus.Failure,
			message: "Run this command as a player.",
		}
	}

	const orbit = resolveDimension(ORBIT_DIM_ID)
	const moon = resolveDimension(MOON_DIM_ID)
	const loc = player.location

	let orbitEntitiesSummary = "n/a"
	if (orbit.dimension) {
		const earths = orbit.dimension.getEntities({ type: EARTH_ENTITY_ID }).length
		const moons = orbit.dimension.getEntities({ type: MOON_ENTITY_ID }).length
		orbitEntitiesSummary = `earth=${earths}, moon=${moons}`
	}

	const lines = [
		`[world] Spike 1A/1B diag`,
		`  current: ${player.dimension.id} (${loc.x.toFixed(1)}, ${loc.y.toFixed(1)}, ${loc.z.toFixed(1)})`,
		`  ${ORBIT_DIM_ID}: ${orbit.dimension ? `OK (${orbitEntitiesSummary})` : `ERR (${orbit.error ?? "unknown"})`}`,
		`  ${MOON_DIM_ID}: ${moon.dimension ? "OK" : `ERR (${moon.error ?? "unknown"})`}`,
	]

	system.run(() => {
		if (player.isValid) {
			player.sendMessage(lines.join("\n"))
		}
	})

	return {
		status: CustomCommandStatus.Success,
		message: "Diagnostics printed to chat.",
	}
}

function handleOrbit(origin: CustomCommandOrigin): CustomCommandResult {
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
		teleportToVoidDimension(
			player,
			ORBIT_DIM_ID,
			"minecraft:tinted_glass",
			(dimension) => {
				applyOrbitFog(player, true)
				ensureOrbitPlanet(player, dimension, EARTH_ENTITY_ID, EARTH_ORBIT_POS)
				ensureOrbitPlanet(player, dimension, MOON_ENTITY_ID, MOON_ORBIT_POS)
			},
		)
	})

	return {
		status: CustomCommandStatus.Success,
		message: `Transferring to ${ORBIT_DIM_ID}...`,
	}
}

function handleMoon(origin: CustomCommandOrigin): CustomCommandResult {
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
		applyOrbitFog(player, false)
		teleportToVoidDimension(player, MOON_DIM_ID, "minecraft:stone")
	})

	return {
		status: CustomCommandStatus.Success,
		message: `Transferring to ${MOON_DIM_ID}...`,
	}
}

function handleEarth(origin: CustomCommandOrigin): CustomCommandResult {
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
		const { dimension, error } = resolveDimension(EARTH_DIM_ID)
		if (!dimension) {
			player.sendMessage(
				`[world] ERROR: failed to resolve ${EARTH_DIM_ID}: ${error ?? "unknown error"}`,
			)
			return
		}
		applyOrbitFog(player, false)
		const target = savedEarthLocations.get(player.id) ?? { x: 0, y: 120, z: 0 }
		player.camera.fade({
			fadeColor: { red: 0, green: 0, blue: 0 },
			fadeTime: { fadeInTime: 0.25, holdTime: 0.3, fadeOutTime: 0.4 },
		})
		player.teleport(target, { dimension })
		player.sendMessage(
			`[world] Returned to ${EARTH_DIM_ID} (${target.x.toFixed(1)}, ${target.y.toFixed(1)}, ${target.z.toFixed(1)})`,
		)
	})

	return {
		status: CustomCommandStatus.Success,
		message: `Returning to ${EARTH_DIM_ID}...`,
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
		message: "Toggling Spike 1A camera...",
	}
}

system.beforeEvents.startup.subscribe((event) => {
	const registry = event.customCommandRegistry

	registry.registerCommand(
		{
			name: "world:diag",
			description: "Inspect Spike 1A/1B custom dimensions and orbit entities",
			permissionLevel: CommandPermissionLevel.Any,
			cheatsRequired: false,
		},
		handleDiag,
	)

	registry.registerCommand(
		{
			name: "world:orbit",
			description: "Teleport to world:orbit with 3D Earth and Moon spheres",
			permissionLevel: CommandPermissionLevel.Any,
			cheatsRequired: false,
		},
		handleOrbit,
	)

	registry.registerCommand(
		{
			name: "world:moon",
			description: "Teleport to custom void dimension world:moon",
			permissionLevel: CommandPermissionLevel.Any,
			cheatsRequired: false,
		},
		handleMoon,
	)

	registry.registerCommand(
		{
			name: "world:earth",
			description: "Return to Overworld (Earth)",
			permissionLevel: CommandPermissionLevel.Any,
			cheatsRequired: false,
		},
		handleEarth,
	)

	registry.registerCommand(
		{
			name: "world:cam",
			description: "Toggle scripted minecraft:free camera test",
			permissionLevel: CommandPermissionLevel.Any,
			cheatsRequired: false,
		},
		handleCam,
	)
})
