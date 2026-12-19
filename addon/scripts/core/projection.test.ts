import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
	geoToOrbitOffset,
	geoToSurface,
	orbitPointToGeo,
	surfaceToGeo,
} from "./projection.ts"
import type { PlanetDefinition } from "./types.ts"

const GLOBAL_EARTH: PlanetDefinition = {
	id: "earth",
	dimensionId: "minecraft:overworld",
	bounds: { minX: -512, maxX: 512, minZ: -256, maxZ: 256 },
	geoBounds: { minLat: -90, maxLat: 90, minLon: -180, maxLon: 180 },
	atmosphereTopY: 300,
	landingY: 160,
	gravity: 1.0,
	breathable: true,
	orbit: {
		entityId: "world:planet_earth",
		center: { x: 0, y: 68, z: 42 },
		radius: 25,
		captureRadius: 32,
	},
}

const REGIONAL_POLYGON: PlanetDefinition = {
	...GLOBAL_EARTH,
	id: "earth_alps",
	bounds: { minX: 0, maxX: 1000, minZ: 0, maxZ: 500 },
	geoBounds: { minLat: 40, maxLat: 50, minLon: 5, maxLon: 25 },
}

describe("projection invariants", () => {
	it("round-trips surface (x, z) <-> (lat, lon) on global planet", () => {
		const samples = [
			{ x: 0, z: 0 },
			{ x: 256, z: -128 },
			{ x: -384, z: 192 },
			{ x: -512, z: -256 },
		]
		for (const pt of samples) {
			const geo = surfaceToGeo(GLOBAL_EARTH, pt.x, pt.z)
			const back = geoToSurface(GLOBAL_EARTH, geo)
			assert.ok(Math.abs(back.x - pt.x) < 1e-6, `x mismatch for ${pt.x}`)
			assert.ok(Math.abs(back.z - pt.z) < 1e-6, `z mismatch for ${pt.z}`)
		}
	})

	it("wraps longitude across antimeridian on global maps", () => {
		const eastEdge = surfaceToGeo(GLOBAL_EARTH, 512, 0)
		const westEdge = surfaceToGeo(GLOBAL_EARTH, -512, 0)
		assert.equal(eastEdge.lon, -180)
		assert.equal(westEdge.lon, -180)

		const wrapped = surfaceToGeo(GLOBAL_EARTH, 512 + 256, 0)
		assert.ok(Math.abs(wrapped.lon - -90) < 1e-6)
	})

	it("clamps regional mini-polygon bounds without wrapping", () => {
		const center = surfaceToGeo(REGIONAL_POLYGON, 500, 250)
		assert.ok(Math.abs(center.lat - 45) < 1e-6)
		assert.ok(Math.abs(center.lon - 15) < 1e-6)

		const clamped = surfaceToGeo(REGIONAL_POLYGON, 2000, -100)
		assert.equal(clamped.lon, 25)
		assert.equal(clamped.lat, 50)
	})

	it("round-trips (lat, lon) <-> 3D orbit sphere point", () => {
		const coords = [
			{ lat: 0, lon: 0 },
			{ lat: 55.75, lon: 37.62 },
			{ lat: -33.86, lon: 151.21 },
			{ lat: 40.71, lon: -74.01 },
		]
		for (const geo of coords) {
			const offset = geoToOrbitOffset(geo, 30)
			const pos = {
				x: GLOBAL_EARTH.orbit.center.x + offset.x,
				y: GLOBAL_EARTH.orbit.center.y + offset.y,
				z: GLOBAL_EARTH.orbit.center.z + offset.z,
			}
			const back = orbitPointToGeo(GLOBAL_EARTH, pos)
			assert.ok(Math.abs(back.lat - geo.lat) < 1e-6)
			assert.ok(Math.abs(back.lon - geo.lon) < 1e-6)
		}
	})
})
