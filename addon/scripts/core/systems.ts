import {
	Atmosphere,
	BodyState,
	type BodyStateComponent,
	type EngineEffect,
	FlightIntent,
	Location,
	Telemetry,
	Vehicle,
	View,
} from "./components.ts"
import type { EntityId, SystemFn } from "./ecs.ts"
import { raycastOrbitPlanet } from "./orbit-nav.ts"
import type { PlanetRegistry } from "./planet-registry.ts"
import { geoToSurface, orbitPointToGeo, surfaceToGeo } from "./projection.ts"
import type { PlanetDefinition } from "./types.ts"

const TRANSITION_COOLDOWN_SECONDS = 2.0
const OXYGEN_DRAIN_PER_SECOND = 4.0
const OXYGEN_REFILL_PER_SECOND = 20.0
const SUFFOCATION_DAMAGE_INTERVAL = 1.0
const HUD_REFRESH_INTERVAL = 0.5
const ROCKET_INITIAL_SPEED = 0.6
const ROCKET_ACCEL_PER_SECOND = 1.4
const ROCKET_MAX_SPEED = 3.2

function emitOrbitArrival(
	effects: EngineEffect[],
	entityId: EntityId,
	registry: PlanetRegistry,
	body: BodyStateComponent,
	fromPlanet: PlanetDefinition | undefined,
): void {
	body.mode = "orbit"
	body.planetId = null
	body.transitionCooldownSeconds = TRANSITION_COOLDOWN_SECONDS

	effects.push(
		{ kind: "set-fog", entityId, fogId: registry.orbit.fogId },
		{
			kind: "teleport",
			entityId,
			dimensionId: registry.orbit.dimensionId,
			pos: { ...registry.orbit.spawn },
			fade: true,
			reason: fromPlanet
				? `Entered orbit above ${fromPlanet.id} (${body.lastGeo.lat.toFixed(1)}, ${body.lastGeo.lon.toFixed(1)})`
				: "Entered orbit",
		},
	)
}

function emitSurfaceLanding(
	effects: EngineEffect[],
	entityId: EntityId,
	body: BodyStateComponent,
	planet: PlanetDefinition,
	landingGeo: { lat: number; lon: number },
): void {
	const surface = geoToSurface(planet, landingGeo)
	body.mode = "surface"
	body.planetId = planet.id
	body.lastGeo = landingGeo
	body.transitionCooldownSeconds = TRANSITION_COOLDOWN_SECONDS

	effects.push(
		{ kind: "set-fog", entityId, fogId: planet.fogId ?? null },
		{
			kind: "teleport",
			entityId,
			dimensionId: planet.dimensionId,
			pos: { x: surface.x, y: planet.landingY, z: surface.z },
			fade: true,
			reason: `Landed on ${planet.id} at (${landingGeo.lat.toFixed(1)}, ${landingGeo.lon.toFixed(1)})`,
		},
	)
}

export function createFlightSystem(
	registry: PlanetRegistry,
	effects: EngineEffect[],
): SystemFn {
	return (ecs, dtSeconds) => {
		for (const [entityId, loc] of ecs.query(Location)) {
			const vehicle = ecs.get(entityId, Vehicle)
			const inOrbit = registry.isOrbitDimension(loc.dimensionId)

			if (vehicle) {
				const reachedCeiling =
					vehicle.launching &&
					vehicle.launchCeilingY > 0 &&
					loc.pos.y >= vehicle.launchCeilingY
				if (!vehicle.ridingRocket || inOrbit || reachedCeiling) {
					if (reachedCeiling && vehicle.targetPlanetId) {
						const target = vehicle.targetPlanetId
						vehicle.launching = false
						vehicle.thrustSpeed = 0
						vehicle.targetPlanetId = null
						vehicle.launchCeilingY = 0
						if (target === "orbit") {
							ecs.set(entityId, FlightIntent, { forceOrbit: true })
						} else {
							const landingGeo =
								target === "earth" ? undefined : { lat: 0, lon: 0 }
							ecs.set(
								entityId,
								FlightIntent,
								landingGeo
									? { targetPlanetId: target, landingGeo }
									: { targetPlanetId: target },
							)
						}
					} else {
						vehicle.launching = false
						vehicle.thrustSpeed = 0
						vehicle.targetPlanetId = null
						vehicle.launchCeilingY = 0
					}
				} else if (vehicle.launching) {
					const base =
						vehicle.thrustSpeed > 0 ? vehicle.thrustSpeed : ROCKET_INITIAL_SPEED
					vehicle.thrustSpeed = Math.min(
						ROCKET_MAX_SPEED,
						base + ROCKET_ACCEL_PER_SECOND * dtSeconds,
					)
					effects.push({
						kind: "rocket-thrust",
						entityId,
						verticalSpeed: vehicle.thrustSpeed,
					})
				}
			}

			const telemetry = ecs.get(entityId, Telemetry)
			if (!telemetry) {
				continue
			}

			if (inOrbit) {
				const view = ecs.get(entityId, View)
				const hit = view
					? raycastOrbitPlanet(registry, view.eyePos, view.dir)
					: undefined
				telemetry.targetedPlanetId = hit ? hit.planet.id : null
				telemetry.targetedGeo = hit ? hit.geo : null
			} else {
				telemetry.targetedPlanetId = null
				telemetry.targetedGeo = null
			}
		}
	}
}

export function createTransitionSystem(
	registry: PlanetRegistry,
	effects: EngineEffect[],
): SystemFn {
	return (ecs, dtSeconds) => {
		for (const [entityId, loc] of ecs.query(Location)) {
			const body = ecs.get(entityId, BodyState)
			if (!body) {
				continue
			}

			if (body.transitionCooldownSeconds > 0) {
				body.transitionCooldownSeconds = Math.max(
					0,
					body.transitionCooldownSeconds - dtSeconds,
				)
			}

			const prevMode = body.mode
			const prevPlanetId = body.planetId
			const currentPlanet = registry.getByDimension(loc.dimensionId)
			const inOrbit = registry.isOrbitDimension(loc.dimensionId)

			if (currentPlanet) {
				body.mode = "surface"
				body.planetId = currentPlanet.id
				body.lastGeo = surfaceToGeo(currentPlanet, loc.pos.x, loc.pos.z)
				if (prevMode === "orbit" || prevPlanetId !== currentPlanet.id) {
					effects.push({
						kind: "set-fog",
						entityId,
						fogId: currentPlanet.fogId ?? null,
					})
				}
			} else if (inOrbit) {
				body.mode = "orbit"
				body.planetId = null
				if (prevMode !== "orbit") {
					effects.push({
						kind: "set-fog",
						entityId,
						fogId: registry.orbit.fogId,
					})
				}
			}

			const resetVehicleOnTransition = (): void => {
				const vehicle = ecs.get(entityId, Vehicle)
				if (vehicle) {
					vehicle.launching = false
					vehicle.thrustSpeed = 0
					vehicle.targetPlanetId = null
					vehicle.launchCeilingY = 0
				}
			}

			// 1. Explicit flight intent (commands / rocket launch / remote) bypasses passive cooldown.
			const intent = ecs.get(entityId, FlightIntent)
			if (intent) {
				ecs.remove(entityId, FlightIntent)
				if (intent.forceOrbit) {
					resetVehicleOnTransition()
					emitOrbitArrival(effects, entityId, registry, body, currentPlanet)
					continue
				}
				if (intent.targetPlanetId) {
					const target = registry.getById(intent.targetPlanetId)
					if (!target) {
						throw new Error(
							`FlightIntent references unknown planet: ${intent.targetPlanetId}`,
						)
					}
					resetVehicleOnTransition()
					const geo = intent.landingGeo ?? body.lastGeo
					emitSurfaceLanding(effects, entityId, body, target, geo)
					continue
				}
			}

			if (body.transitionCooldownSeconds > 0) {
				continue
			}

			// 2. Passive orbit -> surface landing when flying into a planet's capture sphere.
			if (inOrbit) {
				const captured = registry.findCapturePlanet(loc.pos)
				if (captured) {
					resetVehicleOnTransition()
					const geo = orbitPointToGeo(captured, loc.pos)
					emitSurfaceLanding(effects, entityId, body, captured, geo)
				}
			}
		}
	}
}

export function createPhysicsSystem(
	registry: PlanetRegistry,
	effects: EngineEffect[],
): SystemFn {
	return (ecs, dtSeconds) => {
		for (const [entityId, loc] of ecs.query(Location)) {
			const planet = registry.getByDimension(loc.dimensionId)
			const inOrbit = registry.isOrbitDimension(loc.dimensionId)
			if (inOrbit) {
				effects.push({ kind: "apply-orbit-zero-g", entityId })
			} else if (
				planet &&
				planet.gravity > 0 &&
				Math.abs(planet.gravity - 1.0) > 0.01
			) {
				effects.push({
					kind: "apply-gravity",
					entityId,
					gravityScale: planet.gravity,
				})
			}

			const atmo = ecs.get(entityId, Atmosphere)
			if (atmo) {
				const breathable = planet ? planet.breathable : false
				const protectedEnv = breathable || atmo.hasSuit || atmo.inOxygenZone
				const prevSuffocating = atmo.suffocating

				if (protectedEnv) {
					atmo.oxygen = Math.min(
						atmo.maxOxygen,
						atmo.oxygen + OXYGEN_REFILL_PER_SECOND * dtSeconds,
					)
					atmo.suffocating = false
					atmo.suffocationTickAccum = 0
				} else {
					atmo.oxygen = Math.max(
						0,
						atmo.oxygen - OXYGEN_DRAIN_PER_SECOND * dtSeconds,
					)
					atmo.suffocating = atmo.oxygen === 0
					if (atmo.suffocating) {
						atmo.suffocationTickAccum += dtSeconds
						if (atmo.suffocationTickAccum >= SUFFOCATION_DAMAGE_INTERVAL) {
							atmo.suffocationTickAccum -= SUFFOCATION_DAMAGE_INTERVAL
							effects.push({ kind: "suffocation-damage", entityId, amount: 1 })
						}
					}
				}

				const ambientDmg = planet?.ambientDamagePerSecond ?? 0
				if (ambientDmg > 0 && !atmo.hasSuit && !atmo.inOxygenZone) {
					atmo.heatTickAccum += dtSeconds
					if (atmo.heatTickAccum >= SUFFOCATION_DAMAGE_INTERVAL) {
						atmo.heatTickAccum -= SUFFOCATION_DAMAGE_INTERVAL
						effects.push({
							kind: "ambient-heat-damage",
							entityId,
							amount: ambientDmg,
						})
					}
				} else {
					atmo.heatTickAccum = 0
				}

				if (atmo.suffocating && !prevSuffocating) {
					effects.push({
						kind: "oxygen-alert",
						entityId,
						oxygen: atmo.oxygen,
						suffocating: true,
					})
				}
			}

			const telemetry = ecs.get(entityId, Telemetry)
			const vehicle = ecs.get(entityId, Vehicle)
			if (!telemetry) {
				continue
			}

			telemetry.hudCooldownSeconds = Math.max(
				0,
				telemetry.hudCooldownSeconds - dtSeconds,
			)
			const needsHud =
				inOrbit ||
				(planet !== undefined && !planet.breathable) ||
				Boolean(vehicle?.ridingRocket)

			if (needsHud && telemetry.hudCooldownSeconds === 0) {
				telemetry.hudCooldownSeconds = HUD_REFRESH_INTERVAL
				let o2Part = ""
				if (atmo) {
					if (atmo.suffocating) {
						o2Part = "NO O2! EQUIP SPACE HELMET"
					} else {
						let tag = ""
						if (atmo.inOxygenZone) {
							tag = " [O2 DOME]"
						} else if (atmo.hasSuit) {
							tag = " [SUIT]"
						}
						o2Part = `O2:${Math.round(atmo.oxygen)}%${tag}`
					}
				}

				let text: string
				if (inOrbit) {
					const targetPart =
						telemetry.targetedPlanetId && telemetry.targetedGeo
							? `Target: ${telemetry.targetedPlanetId} (${telemetry.targetedGeo.lat.toFixed(1)}, ${telemetry.targetedGeo.lon.toFixed(1)})`
							: "Look at a planet sphere"
					text = `ORBIT | ${targetPart} | ${o2Part}`
				} else if (vehicle?.launching && planet) {
					text = `LAUNCH Y:${Math.round(loc.pos.y)}/${planet.atmosphereTopY} | ${o2Part}`
				} else if (vehicle?.ridingRocket) {
					text = `ROCKET READY — use Flight Computer or /world:launch | ${o2Part}`
				} else if (planet) {
					const heatTag =
						(planet.ambientDamagePerSecond ?? 0) > 0 &&
						!atmo?.hasSuit &&
						!atmo?.inOxygenZone
							? " | HEAT!"
							: ""
					text = `${planet.id.toUpperCase()} g:${planet.gravity}${heatTag} | ${o2Part}`
				} else {
					text = o2Part
				}

				effects.push({ kind: "hud-update", entityId, text })
			}
		}
	}
}
