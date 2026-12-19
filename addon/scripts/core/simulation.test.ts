import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import {
	Atmosphere,
	BodyState,
	type EngineEffect,
	FlightIntent,
	Location,
} from "./components.ts"
import { EcsWorld } from "./ecs.ts"
import { PlanetRegistry } from "./planet-registry.ts"
import { geoToOrbitOffset, surfaceToGeo } from "./projection.ts"
import { createPhysicsSystem, createTransitionSystem } from "./systems.ts"
import type { PlanetsConfig } from "./types.ts"

const CONFIG_PATH = path.resolve(process.cwd(), "config", "planets.json")
const REAL_CONFIG = JSON.parse(
	readFileSync(CONFIG_PATH, "utf8"),
) as PlanetsConfig

describe("PlanetRegistry validation", () => {
	it("loads real config/planets.json without error", () => {
		const registry = new PlanetRegistry(REAL_CONFIG)
		assert.equal(registry.all().length, 2)
		assert.equal(registry.getById("earth")?.dimensionId, "minecraft:overworld")
		assert.equal(registry.getById("moon")?.dimensionId, "world:moon")
	})

	it("rejects invalid captureRadius <= radius", () => {
		const broken: PlanetsConfig = structuredClone(REAL_CONFIG)
		const first = broken.planets[0]
		assert.ok(first)
		first.orbit.captureRadius = first.orbit.radius
		assert.throws(() => new PlanetRegistry(broken), /captureRadius/)
	})

	it("rejects duplicate dimensionId", () => {
		const broken: PlanetsConfig = structuredClone(REAL_CONFIG)
		const second = broken.planets[1]
		assert.ok(second)
		second.dimensionId = "minecraft:overworld"
		assert.throws(() => new PlanetRegistry(broken), /duplicate dimensionId/)
	})
})

describe("ECS transition & planetary physics", () => {
	it("transitions Earth -> Orbit at atmosphereTopY and resists ping-pong during cooldown", () => {
		const registry = new PlanetRegistry(REAL_CONFIG)
		const effects: EngineEffect[] = []
		const ecs = new EcsWorld()
		ecs.addSystem(createTransitionSystem(registry, effects))

		const player = ecs.createEntity()
		ecs.set(player, Location, {
			dimensionId: "minecraft:overworld",
			pos: { x: 128, y: 305, z: -64 },
		})
		ecs.set(player, BodyState, {
			mode: "surface",
			planetId: "earth",
			lastGeo: { lat: 0, lon: 0 },
			transitionCooldownSeconds: 0,
		})

		ecs.tick(0.1)

		const tp = effects.find((e) => e.kind === "teleport")
		assert.ok(tp && tp.kind === "teleport")
		assert.equal(tp.dimensionId, "world:orbit")

		const fog = effects.find((e) => e.kind === "set-orbit-fog")
		assert.ok(fog && fog.kind === "set-orbit-fog" && fog.enabled)

		// Even if still near boundary on the very next tick, cooldown prevents immediate re-trigger.
		effects.length = 0
		ecs.set(player, Location, {
			dimensionId: "world:orbit",
			pos: { x: 0, y: 68, z: 42 },
		})
		ecs.tick(0.1)
		assert.equal(effects.length, 0)
	})

	it("lands on Moon at projected (x, z) when entering capture sphere in Orbit", () => {
		const registry = new PlanetRegistry(REAL_CONFIG)
		const moon = registry.getById("moon")
		assert.ok(moon)

		const effects: EngineEffect[] = []
		const ecs = new EcsWorld()
		ecs.addSystem(createTransitionSystem(registry, effects))

		const approachGeo = { lat: 30, lon: -90 }
		const offset = geoToOrbitOffset(approachGeo, moon.orbit.captureRadius - 1)
		const player = ecs.createEntity()
		ecs.set(player, Location, {
			dimensionId: "world:orbit",
			pos: {
				x: moon.orbit.center.x + offset.x,
				y: moon.orbit.center.y + offset.y,
				z: moon.orbit.center.z + offset.z,
			},
		})
		ecs.set(player, BodyState, {
			mode: "orbit",
			planetId: null,
			lastGeo: { lat: 0, lon: 0 },
			transitionCooldownSeconds: 0,
		})

		ecs.tick(0.1)

		const tp = effects.find((e) => e.kind === "teleport")
		assert.ok(tp && tp.kind === "teleport")
		assert.equal(tp.dimensionId, "world:moon")
		const landedGeo = surfaceToGeo(moon, tp.pos.x, tp.pos.z)
		assert.ok(Math.abs(landedGeo.lat - approachGeo.lat) < 1e-4)
		assert.ok(Math.abs(landedGeo.lon - approachGeo.lon) < 1e-4)
	})

	it("fails fast when FlightIntent names an unknown planet", () => {
		const registry = new PlanetRegistry(REAL_CONFIG)
		const effects: EngineEffect[] = []
		const ecs = new EcsWorld()
		ecs.addSystem(createTransitionSystem(registry, effects))

		const player = ecs.createEntity()
		ecs.set(player, Location, {
			dimensionId: "world:orbit",
			pos: { x: 0, y: 65, z: 0 },
		})
		ecs.set(player, BodyState, {
			mode: "orbit",
			planetId: null,
			lastGeo: { lat: 0, lon: 0 },
			transitionCooldownSeconds: 0,
		})
		ecs.set(player, FlightIntent, { targetPlanetId: "pluto" })

		assert.throws(() => ecs.tick(0.1), /unknown planet: pluto/)
	})

	it("emits Moon low gravity and drains oxygen without suit, refills on Earth", () => {
		const registry = new PlanetRegistry(REAL_CONFIG)
		const effects: EngineEffect[] = []
		const ecs = new EcsWorld()
		ecs.addSystem(createPhysicsSystem(registry, effects))

		const player = ecs.createEntity()
		ecs.set(player, Location, {
			dimensionId: "world:moon",
			pos: { x: 0, y: 66, z: 0 },
		})
		ecs.set(player, Atmosphere, {
			oxygen: 4,
			maxOxygen: 100,
			hasSuit: false,
			suffocating: false,
		})

		ecs.tick(1.0)
		const grav = effects.find((e) => e.kind === "apply-gravity")
		assert.ok(grav && grav.kind === "apply-gravity")
		assert.equal(grav.gravityScale, 0.165)

		const alert = effects.find((e) => e.kind === "oxygen-alert")
		assert.ok(alert && alert.kind === "oxygen-alert" && alert.suffocating)
		assert.equal(ecs.get(player, Atmosphere)?.oxygen, 0)

		// Move back to Earth -> oxygen recovers.
		effects.length = 0
		ecs.set(player, Location, {
			dimensionId: "minecraft:overworld",
			pos: { x: 0, y: 70, z: 0 },
		})
		ecs.tick(1.0)
		const atmo = ecs.get(player, Atmosphere)
		assert.ok(atmo && atmo.oxygen > 0 && !atmo.suffocating)
	})
})
