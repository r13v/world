import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { raycastOrbitPlanet } from "./orbit-nav.ts"
import { PlanetRegistry } from "./planet-registry.ts"
import type { PlanetsConfig } from "./types.ts"

const CONFIG_PATH = path.resolve(process.cwd(), "config", "planets.json")
const REAL_CONFIG = JSON.parse(
	readFileSync(CONFIG_PATH, "utf8"),
) as PlanetsConfig

describe("orbit raycast targeting", () => {
	it("hits Earth sphere when looking straight toward it and returns valid lat/lon", () => {
		const registry = new PlanetRegistry(REAL_CONFIG)
		const earth = registry.getById("earth")
		assert.ok(earth)

		// Player at Orbit spawn (0, 68, 0) looking +Z toward Earth center (0, 68, 42).
		const hit = raycastOrbitPlanet(
			registry,
			{ x: 0, y: 68, z: 0 },
			{ x: 0, y: 0, z: 1 },
		)
		assert.ok(hit)
		assert.equal(hit.planet.id, "earth")
		// Nearest face of Earth at (0, 68, 42 - 25 = 17) has offset (0, 0, -25) => lat=0, lon=0.
		assert.ok(Math.abs(hit.distance - 17) < 1e-6)
		assert.ok(Math.abs(hit.geo.lat) < 1e-6)
		assert.ok(Math.abs(hit.geo.lon) < 1e-6)
	})

	it("returns undefined when looking away into empty space", () => {
		const registry = new PlanetRegistry(REAL_CONFIG)
		const hit = raycastOrbitPlanet(
			registry,
			{ x: 0, y: 65, z: 0 },
			{ x: 0, y: 0, z: -1 },
		)
		assert.equal(hit, undefined)
	})

	it("hits Moon sphere when looking toward Moon center", () => {
		const registry = new PlanetRegistry(REAL_CONFIG)
		const moon = registry.getById("moon")
		assert.ok(moon)

		const hit = raycastOrbitPlanet(
			registry,
			{ x: 0, y: 65, z: 0 },
			{
				x: moon.orbit.center.x,
				y: moon.orbit.center.y - 65,
				z: moon.orbit.center.z,
			},
		)
		assert.ok(hit)
		assert.equal(hit.planet.id, "moon")
	})
})
