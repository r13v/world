import {
	Atmosphere,
	BodyState,
	type BodyStateComponent,
	type EngineEffect,
	FlightIntent,
	Location,
} from "./components.ts"
import type { EntityId, SystemFn } from "./ecs.ts"
import type { PlanetRegistry } from "./planet-registry.ts"
import {
	geoToOrbitOffset,
	geoToSurface,
	orbitPointToGeo,
	surfaceToGeo,
} from "./projection.ts"
import type { PlanetDefinition, Vec3 } from "./types.ts"

const TRANSITION_COOLDOWN_SECONDS = 2.0
const ORBIT_DEPARTURE_MARGIN = 6.0
const OXYGEN_DRAIN_PER_SECOND = 4.0
const OXYGEN_REFILL_PER_SECOND = 20.0

function emitOrbitArrival(
	effects: EngineEffect[],
	entityId: EntityId,
	registry: PlanetRegistry,
	body: BodyStateComponent,
	fromPlanet: PlanetDefinition | undefined,
): void {
	let targetPos: Vec3 = { ...registry.orbit.spawn }
	if (fromPlanet) {
		const offset = geoToOrbitOffset(
			body.lastGeo,
			fromPlanet.orbit.captureRadius + ORBIT_DEPARTURE_MARGIN,
		)
		targetPos = {
			x: fromPlanet.orbit.center.x + offset.x,
			y: fromPlanet.orbit.center.y + offset.y,
			z: fromPlanet.orbit.center.z + offset.z,
		}
	}

	body.mode = "orbit"
	body.planetId = null
	body.transitionCooldownSeconds = TRANSITION_COOLDOWN_SECONDS

	effects.push(
		{ kind: "set-orbit-fog", entityId, enabled: true },
		{
			kind: "teleport",
			entityId,
			dimensionId: registry.orbit.dimensionId,
			pos: targetPos,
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
		{ kind: "set-orbit-fog", entityId, enabled: false },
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

			const currentPlanet = registry.getByDimension(loc.dimensionId)
			const inOrbit = registry.isOrbitDimension(loc.dimensionId)

			if (currentPlanet) {
				body.mode = "surface"
				body.planetId = currentPlanet.id
				body.lastGeo = surfaceToGeo(currentPlanet, loc.pos.x, loc.pos.z)
			} else if (inOrbit) {
				body.mode = "orbit"
				body.planetId = null
			}

			// 1. Explicit flight intent (commands / ship controls) bypasses passive cooldown.
			const intent = ecs.get(entityId, FlightIntent)
			if (intent) {
				ecs.remove(entityId, FlightIntent)
				if (intent.forceOrbit) {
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
					const geo = intent.landingGeo ?? body.lastGeo
					emitSurfaceLanding(effects, entityId, body, target, geo)
					continue
				}
			}

			if (body.transitionCooldownSeconds > 0) {
				continue
			}

			// 2. Passive surface -> orbit transition when crossing atmosphere ceiling.
			if (currentPlanet && loc.pos.y >= currentPlanet.atmosphereTopY) {
				emitOrbitArrival(effects, entityId, registry, body, currentPlanet)
				continue
			}

			// 3. Passive orbit -> surface landing when entering a planet's capture sphere.
			if (inOrbit) {
				const captured = registry.findCapturePlanet(loc.pos)
				if (captured) {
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
			const gravityScale = planet ? planet.gravity : 0.0
			if (gravityScale < 0.99 && gravityScale > 0) {
				effects.push({ kind: "apply-gravity", entityId, gravityScale })
			}

			const atmo = ecs.get(entityId, Atmosphere)
			if (!atmo) {
				continue
			}

			const breathable = planet ? planet.breathable : false
			const prevSuffocating = atmo.suffocating

			if (breathable || atmo.hasSuit) {
				atmo.oxygen = Math.min(
					atmo.maxOxygen,
					atmo.oxygen + OXYGEN_REFILL_PER_SECOND * dtSeconds,
				)
				atmo.suffocating = false
			} else {
				atmo.oxygen = Math.max(
					0,
					atmo.oxygen - OXYGEN_DRAIN_PER_SECOND * dtSeconds,
				)
				atmo.suffocating = atmo.oxygen === 0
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
	}
}
