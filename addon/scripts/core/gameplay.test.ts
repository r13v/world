import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import {
	Atmosphere,
	type EngineEffect,
	Location,
	Telemetry,
} from "./components.ts"
import { EcsWorld } from "./ecs.ts"
import {
	computeHotColdTier,
	evaluatePassportRewards,
	getCityMerchantRole,
	isInsideOxygenDome,
	isPeakReached,
	isSafeMeteoriteSpot,
	METEORITE_SAFE_RADIUS,
	OXYGEN_DOME_RADIUS,
} from "./gameplay.ts"
import { PlanetRegistry } from "./planet-registry.ts"
import { createPhysicsSystem } from "./systems.ts"
import type { PlanetsConfig } from "./types.ts"

const REAL_CONFIG = JSON.parse(
	readFileSync(path.join(process.cwd(), "config", "planets.json"), "utf8"),
) as PlanetsConfig

describe("M8a pure gameplay rules", () => {
	it("oxygen dome checks 3D radius and same-dimension isolation", () => {
		const gens = [{ dimensionId: "world:mars", x: 10, y: 70, z: -20 }]
		assert.equal(
			isInsideOxygenDome("world:mars", { x: 10, y: 70, z: -20 }, gens),
			true,
		)
		assert.equal(
			isInsideOxygenDome(
				"world:mars",
				{ x: 10 + OXYGEN_DOME_RADIUS, y: 70, z: -20 },
				gens,
			),
			true,
		)
		assert.equal(
			isInsideOxygenDome(
				"world:mars",
				{ x: 10 + OXYGEN_DOME_RADIUS + 1, y: 70, z: -20 },
				gens,
			),
			false,
		)
		assert.equal(
			isInsideOxygenDome("world:moon", { x: 10, y: 70, z: -20 }, gens),
			false,
		)
	})

	it("ECS physics system refills oxygen and shields Venus heat inside an oxygen dome", () => {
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
			oxygen: 50,
			maxOxygen: 100,
			hasSuit: false,
			inOxygenZone: true,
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
		const atmo = ecs.get(player, Atmosphere)
		assert.ok(atmo && atmo.oxygen > 50)
		assert.equal(
			effects.some((e) => e.kind === "ambient-heat-damage"),
			false,
		)
		assert.equal(
			effects.some((e) => e.kind === "suffocation-damage"),
			false,
		)
		const hud = effects.find((e) => e.kind === "hud-update")
		assert.ok(
			hud && hud.kind === "hud-update" && hud.text.includes("[O2 DOME]"),
		)
	})

	it("passport reward milestones are idempotent and pick highest unlocked title", () => {
		const claimed = new Set<string>()
		const first = evaluatePassportRewards(5, 1, claimed)
		assert.equal(first.newlyUnlocked.length, 1)
		assert.equal(first.newlyUnlocked[0]?.rewardItemId, "world:jetpack")
		assert.equal(first.highestTitleKey, "world.title.traveler")

		claimed.add("cities_5")
		const repeat = evaluatePassportRewards(6, 1, claimed)
		assert.equal(repeat.newlyUnlocked.length, 0)
		assert.equal(repeat.highestTitleKey, "world.title.traveler")

		const explorer = evaluatePassportRewards(10, 5, claimed)
		assert.deepEqual(
			explorer.newlyUnlocked.map((m) => m.id),
			["planets_3", "planets_5"],
		)
		assert.equal(explorer.highestTitleKey, "world.title.captain")
	})

	it("meteorite safe-spot check enforces 45-block clearance beyond city edge and bases", () => {
		const exclusions = [
			{ x: 0, z: 0 },
			{ x: 100, z: 100, radius: 34 },
		]
		assert.equal(isSafeMeteoriteSpot(20, 20, exclusions), false)
		assert.equal(
			isSafeMeteoriteSpot(METEORITE_SAFE_RADIUS - 1, 0, exclusions),
			false,
		)
		assert.equal(
			isSafeMeteoriteSpot(METEORITE_SAFE_RADIUS, 0, exclusions),
			true,
		)
		// City at (100, 100) radius 34 requires 34 + 45 = 79 blocks from center.
		assert.equal(isSafeMeteoriteSpot(178, 100, exclusions), false)
		assert.equal(isSafeMeteoriteSpot(179, 100, exclusions), true)
	})

	it("minigame helpers classify Hide-and-Seek hot/cold tiers and Peak Race finish", () => {
		assert.equal(computeHotColdTier(2.5), "caught")
		assert.equal(computeHotColdTier(8), "burning")
		assert.equal(computeHotColdTier(18), "hot")
		assert.equal(computeHotColdTier(35), "warm")
		assert.equal(computeHotColdTier(60), "cold")
		assert.equal(computeHotColdTier(95), "freezing")

		const peak = { x: 100, z: -50, minY: 165 }
		assert.equal(isPeakReached({ x: 105, y: 160, z: -50 }, peak), false)
		assert.equal(isPeakReached({ x: 105, y: 168, z: -50 }, peak), true)
		assert.equal(isPeakReached({ x: 130, y: 170, z: -50 }, peak), false)
		assert.equal(getCityMerchantRole("paris"), "baker")
		assert.equal(getCityMerchantRole("izhevsk"), "master")
		assert.equal(getCityMerchantRole("batumi"), "captain")
	})
})
