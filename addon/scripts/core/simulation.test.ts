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
	Telemetry,
	Vehicle,
	View,
} from "./components.ts"
import { EcsWorld } from "./ecs.ts"
import { PlanetRegistry } from "./planet-registry.ts"
import { geoToOrbitOffset, surfaceToGeo } from "./projection.ts"
import {
	createFlightSystem,
	createPhysicsSystem,
	createTransitionSystem,
} from "./systems.ts"
import type { PlanetsConfig } from "./types.ts"

const CONFIG_PATH = path.resolve(process.cwd(), "config", "planets.json")
const REAL_CONFIG = JSON.parse(
	readFileSync(CONFIG_PATH, "utf8"),
) as PlanetsConfig

describe("PlanetRegistry validation", () => {
	it("loads real config/planets.json with all 7 planets without error", () => {
		const registry = new PlanetRegistry(REAL_CONFIG)
		assert.equal(registry.all().length, 7)
		assert.equal(registry.getById("earth")?.dimensionId, "minecraft:overworld")
		assert.equal(registry.getById("moon")?.dimensionId, "world:moon")
		assert.equal(registry.getById("mars")?.dimensionId, "world:mars")
		assert.equal(registry.getById("mars")?.fogId, "world:mars_fog")
		assert.equal(registry.getById("venus")?.dimensionId, "world:venus")
		assert.equal(registry.getById("venus")?.fogId, "world:venus_fog")
		assert.equal(registry.getById("jupiter")?.dimensionId, "world:jupiter")
		assert.equal(registry.getById("jupiter")?.gravity, 2.5)
		assert.equal(registry.getById("saturn")?.dimensionId, "world:saturn")
		assert.equal(registry.getById("saturn")?.gravity, 0.45)
		assert.equal(registry.getById("europa")?.dimensionId, "world:europa")
		assert.equal(registry.getById("europa")?.gravity, 0.134)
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

	it("rejects overlapping orbit capture spheres", () => {
		const broken: PlanetsConfig = structuredClone(REAL_CONFIG)
		const moon = broken.planets[1]
		assert.ok(moon)
		moon.orbit.center = { x: 10, y: 68, z: 42 }
		assert.throws(() => new PlanetRegistry(broken), /overlap/)
	})
})

describe("ECS rocket launch, transitions, and planetary physics", () => {
	it("does NOT teleport flying players into Orbit passively when ascending above atmosphereTopY", () => {
		const registry = new PlanetRegistry(REAL_CONFIG)
		const effects: EngineEffect[] = []
		const ecs = new EcsWorld()
		ecs.addSystem(createTransitionSystem(registry, effects))

		const player = ecs.createEntity()
		ecs.set(player, Location, {
			dimensionId: "minecraft:overworld",
			pos: { x: 100, y: 350, z: -40 },
		})
		ecs.set(player, BodyState, {
			mode: "surface",
			planetId: "earth",
			lastGeo: { lat: 40.4, lon: -3.7 },
			transitionCooldownSeconds: 0,
		})

		ecs.tick(0.1)
		assert.equal(
			effects.some((e) => e.kind === "teleport"),
			false,
		)
	})

	it("launches rocket directly to chosen destination planet (e.g. Mars) without forcing Orbit", () => {
		const registry = new PlanetRegistry(REAL_CONFIG)
		const effects: EngineEffect[] = []
		const ecs = new EcsWorld()
		ecs.addSystem(createFlightSystem(registry, effects))
		ecs.addSystem(createTransitionSystem(registry, effects))

		const player = ecs.createEntity()
		const loc = {
			dimensionId: "minecraft:overworld",
			pos: { x: 100, y: 100, z: -40 },
		}
		ecs.set(player, Location, loc)
		ecs.set(player, BodyState, {
			mode: "surface",
			planetId: "earth",
			lastGeo: { lat: 55.75, lon: 37.62 },
			transitionCooldownSeconds: 0,
		})
		ecs.set(player, Vehicle, {
			ridingRocket: true,
			launching: true,
			thrustSpeed: 0,
			targetPlanetId: "mars",
			launchCeilingY: 112,
		})

		let landedOnMars = false
		let thrustOnTransitionTick = false
		for (let i = 0; i < 20; i += 1) {
			effects.length = 0
			ecs.tick(0.1)
			const thrust = effects.find((e) => e.kind === "rocket-thrust")
			const tp = effects.find((e) => e.kind === "teleport")
			if (tp && tp.kind === "teleport" && tp.dimensionId === "world:mars") {
				landedOnMars = true
				thrustOnTransitionTick = thrust !== undefined
				break
			}
			if (thrust && thrust.kind === "rocket-thrust") {
				loc.pos.y += thrust.verticalSpeed
			}
		}

		assert.equal(landedOnMars, true)
		assert.equal(thrustOnTransitionTick, false)
		assert.equal(ecs.get(player, Vehicle)?.launching, false)
		assert.equal(ecs.get(player, Vehicle)?.targetPlanetId, null)
	})

	it("cancels rocket launch immediately if player dismounts", () => {
		const registry = new PlanetRegistry(REAL_CONFIG)
		const effects: EngineEffect[] = []
		const ecs = new EcsWorld()
		ecs.addSystem(createFlightSystem(registry, effects))

		const player = ecs.createEntity()
		ecs.set(player, Location, {
			dimensionId: "minecraft:overworld",
			pos: { x: 0, y: 120, z: 0 },
		})
		ecs.set(player, Vehicle, {
			ridingRocket: false,
			launching: true,
			thrustSpeed: 2.0,
			targetPlanetId: "moon",
			launchCeilingY: 150,
		})

		ecs.tick(0.1)
		assert.equal(ecs.get(player, Vehicle)?.launching, false)
		assert.equal(ecs.get(player, Vehicle)?.thrustSpeed, 0)
		assert.equal(ecs.get(player, Vehicle)?.targetPlanetId, null)
		assert.equal(
			effects.some((e) => e.kind === "rocket-thrust"),
			false,
		)
	})

	it("tracks targeted planet in Orbit via View raycast and clears on surface", () => {
		const registry = new PlanetRegistry(REAL_CONFIG)
		const effects: EngineEffect[] = []
		const ecs = new EcsWorld()
		ecs.addSystem(createFlightSystem(registry, effects))

		const player = ecs.createEntity()
		ecs.set(player, Location, {
			dimensionId: "world:orbit",
			pos: { x: 0, y: 68, z: 0 },
		})
		ecs.set(player, View, {
			eyePos: { x: 0, y: 68, z: 0 },
			dir: { x: 0, y: 0, z: 1 },
		})
		ecs.set(player, Telemetry, {
			hudCooldownSeconds: 0,
			targetedPlanetId: null,
			targetedGeo: null,
		})

		ecs.tick(0.1)
		const tel = ecs.get(player, Telemetry)
		assert.equal(tel?.targetedPlanetId, "earth")
		assert.ok(tel?.targetedGeo)

		ecs.set(player, Location, {
			dimensionId: "minecraft:overworld",
			pos: { x: 0, y: 70, z: 0 },
		})
		ecs.tick(0.1)
		assert.equal(tel?.targetedPlanetId, null)
		assert.equal(tel?.targetedGeo, null)
	})

	it("lands on Moon at projected (x, z) and blocks ping-pong during cooldown", () => {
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

		// Cooldown blocks immediate re-trigger on next tick.
		effects.length = 0
		ecs.set(player, Location, {
			dimensionId: "world:moon",
			pos: { x: 0, y: moon.atmosphereTopY + 5, z: 0 },
		})
		ecs.tick(0.1)
		assert.equal(effects.length, 0)
	})

	it("clears orbit fog on unmanaged respawn from Orbit to Earth and emits zero-g in Orbit", () => {
		const registry = new PlanetRegistry(REAL_CONFIG)
		const effects: EngineEffect[] = []
		const ecs = new EcsWorld()
		ecs.addSystem(createTransitionSystem(registry, effects))
		ecs.addSystem(createPhysicsSystem(registry, effects))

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

		ecs.tick(0.1)
		assert.ok(effects.some((e) => e.kind === "apply-orbit-zero-g"))

		// Simulate death/respawn in Overworld without an ECS teleport transition.
		effects.length = 0
		ecs.set(player, Location, {
			dimensionId: "minecraft:overworld",
			pos: { x: 0, y: 70, z: 0 },
		})
		ecs.tick(0.1)
		assert.ok(effects.some((e) => e.kind === "set-fog" && e.fogId === null))
	})

	it("applies Mars dusty fog and 0.38g gravity on Mars landing", () => {
		const registry = new PlanetRegistry(REAL_CONFIG)
		const effects: EngineEffect[] = []
		const ecs = new EcsWorld()
		ecs.addSystem(createTransitionSystem(registry, effects))
		ecs.addSystem(createPhysicsSystem(registry, effects))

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
		ecs.set(player, FlightIntent, { targetPlanetId: "mars" })

		ecs.tick(0.1)
		assert.ok(
			effects.some((e) => e.kind === "set-fog" && e.fogId === "world:mars_fog"),
		)

		effects.length = 0
		ecs.set(player, Location, {
			dimensionId: "world:mars",
			pos: { x: 0, y: 104, z: 0 },
		})
		ecs.tick(0.1)
		assert.ok(
			effects.some(
				(e) => e.kind === "apply-gravity" && e.gravityScale === 0.38,
			),
		)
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

	it("emits Moon low gravity, suffocation damage, and NO O2 HUD warning without suit; stops when suit equipped", () => {
		const registry = new PlanetRegistry(REAL_CONFIG)
		const effects: EngineEffect[] = []
		const ecs = new EcsWorld()
		ecs.addSystem(createPhysicsSystem(registry, effects))

		const player = ecs.createEntity()
		ecs.set(player, Location, {
			dimensionId: "world:moon",
			pos: { x: 0, y: 76, z: 0 },
		})
		ecs.set(player, Atmosphere, {
			oxygen: 4,
			maxOxygen: 100,
			hasSuit: false,
			inOxygenZone: false,
			suffocating: false,
			suffocationTickAccum: 0,
			heatTickAccum: 0,
		})
		ecs.set(player, Telemetry, {
			hudCooldownSeconds: 0,
			targetedPlanetId: null,
			targetedGeo: null,
		})

		ecs.tick(1.0)
		assert.ok(
			effects.some(
				(e) => e.kind === "apply-gravity" && e.gravityScale === 0.165,
			),
		)
		assert.ok(effects.some((e) => e.kind === "oxygen-alert" && e.suffocating))
		assert.ok(effects.some((e) => e.kind === "suffocation-damage"))
		const hud = effects.find((e) => e.kind === "hud-update")
		assert.ok(hud && hud.kind === "hud-update" && hud.text.includes("NO O2!"))

		// Equip space helmet -> stops suffocation and refills oxygen even on the Moon.
		effects.length = 0
		const atmo = ecs.get(player, Atmosphere)
		assert.ok(atmo)
		atmo.hasSuit = true
		ecs.tick(1.0)
		assert.equal(atmo.suffocating, false)
		assert.ok(atmo.oxygen > 0)
		assert.equal(
			effects.some((e) => e.kind === "suffocation-damage"),
			false,
		)
	})

	it("emits Venus heat hazard without suit and Jupiter 2.5g heavy gravity", () => {
		const registry = new PlanetRegistry(REAL_CONFIG)
		const effects: EngineEffect[] = []
		const ecs = new EcsWorld()
		ecs.addSystem(createPhysicsSystem(registry, effects))

		const player = ecs.createEntity()
		ecs.set(player, Location, {
			dimensionId: "world:venus",
			pos: { x: 0, y: 100, z: 0 },
		})
		ecs.set(player, Atmosphere, {
			oxygen: 100,
			maxOxygen: 100,
			hasSuit: false,
			inOxygenZone: false,
			suffocating: false,
			suffocationTickAccum: 0,
			heatTickAccum: 0,
		})

		ecs.tick(1.0)
		assert.ok(effects.some((e) => e.kind === "ambient-heat-damage"))

		// Suit shields from Venus ambient heat
		effects.length = 0
		const atmo = ecs.get(player, Atmosphere)
		assert.ok(atmo)
		atmo.hasSuit = true
		ecs.tick(1.0)
		assert.equal(
			effects.some((e) => e.kind === "ambient-heat-damage"),
			false,
		)

		// Jupiter emits heavy gravity (2.5g)
		effects.length = 0
		ecs.set(player, Location, {
			dimensionId: "world:jupiter",
			pos: { x: 0, y: 116, z: 0 },
		})
		ecs.tick(0.1)
		assert.ok(
			effects.some((e) => e.kind === "apply-gravity" && e.gravityScale === 2.5),
		)
	})
})
