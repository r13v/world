import type {
	OrbitDimensionConfig,
	PlanetDefinition,
	PlanetsConfig,
	Vec3,
} from "./types.ts"

function assertFinite(value: number, label: string): void {
	if (!Number.isFinite(value)) {
		throw new Error(`Invalid planet config: ${label} must be finite`)
	}
}

function validatePlanet(p: PlanetDefinition): void {
	if (p.id.trim().length === 0) {
		throw new Error("Invalid planet config: planet id must not be empty")
	}
	if (p.dimensionId.trim().length === 0) {
		throw new Error(`Invalid planet config (${p.id}): dimensionId is empty`)
	}
	assertFinite(p.bounds.minX, `${p.id}.bounds.minX`)
	assertFinite(p.bounds.maxX, `${p.id}.bounds.maxX`)
	assertFinite(p.bounds.minZ, `${p.id}.bounds.minZ`)
	assertFinite(p.bounds.maxZ, `${p.id}.bounds.maxZ`)
	if (p.bounds.minX >= p.bounds.maxX || p.bounds.minZ >= p.bounds.maxZ) {
		throw new Error(
			`Invalid planet config (${p.id}): bounds min must be less than max`,
		)
	}

	assertFinite(p.geoBounds.minLat, `${p.id}.geoBounds.minLat`)
	assertFinite(p.geoBounds.maxLat, `${p.id}.geoBounds.maxLat`)
	assertFinite(p.geoBounds.minLon, `${p.id}.geoBounds.minLon`)
	assertFinite(p.geoBounds.maxLon, `${p.id}.geoBounds.maxLon`)
	if (
		p.geoBounds.minLat < -90 ||
		p.geoBounds.maxLat > 90 ||
		p.geoBounds.minLat >= p.geoBounds.maxLat
	) {
		throw new Error(`Invalid planet config (${p.id}): invalid latitude range`)
	}
	if (
		p.geoBounds.minLon < -180 ||
		p.geoBounds.maxLon > 180 ||
		p.geoBounds.minLon >= p.geoBounds.maxLon
	) {
		throw new Error(`Invalid planet config (${p.id}): invalid longitude range`)
	}

	assertFinite(p.gravity, `${p.id}.gravity`)
	if (p.gravity <= 0) {
		throw new Error(`Invalid planet config (${p.id}): gravity must be positive`)
	}
	if (p.orbit.radius <= 0 || p.orbit.captureRadius <= p.orbit.radius) {
		throw new Error(
			`Invalid planet config (${p.id}): captureRadius must exceed radius > 0`,
		)
	}
}

function distance3(a: Vec3, b: Vec3): number {
	return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

export class PlanetRegistry {
	readonly orbit: OrbitDimensionConfig
	readonly #byId = new Map<string, PlanetDefinition>()
	readonly #byDimension = new Map<string, PlanetDefinition>()
	readonly #list: PlanetDefinition[]

	constructor(config: PlanetsConfig) {
		if (config.orbit.dimensionId.trim().length === 0) {
			throw new Error("Invalid planet config: orbit.dimensionId is empty")
		}
		if (config.planets.length === 0) {
			throw new Error("Invalid planet config: planets list is empty")
		}

		this.orbit = config.orbit
		this.#list = [...config.planets]

		for (const planet of config.planets) {
			validatePlanet(planet)
			if (planet.dimensionId === config.orbit.dimensionId) {
				throw new Error(
					`Invalid planet config (${planet.id}): dimensionId collides with orbit`,
				)
			}
			if (this.#byId.has(planet.id)) {
				throw new Error(`Invalid planet config: duplicate id ${planet.id}`)
			}
			if (this.#byDimension.has(planet.dimensionId)) {
				throw new Error(
					`Invalid planet config: duplicate dimensionId ${planet.dimensionId}`,
				)
			}
			this.#byId.set(planet.id, planet)
			this.#byDimension.set(planet.dimensionId, planet)
		}

		for (let i = 0; i < this.#list.length; i += 1) {
			const a = this.#list[i]
			if (!a) {
				continue
			}
			for (let j = i + 1; j < this.#list.length; j += 1) {
				const b = this.#list[j]
				if (!b) {
					continue
				}
				const sep = distance3(a.orbit.center, b.orbit.center)
				const minSep = a.orbit.captureRadius + b.orbit.captureRadius
				if (sep <= minSep) {
					throw new Error(
						`Invalid planet config: orbit capture spheres of ${a.id} and ${b.id} overlap (${sep.toFixed(1)} <= ${minSep})`,
					)
				}
			}
		}
	}

	all(): readonly PlanetDefinition[] {
		return this.#list
	}

	getById(id: string): PlanetDefinition | undefined {
		return this.#byId.get(id)
	}

	getByDimension(dimensionId: string): PlanetDefinition | undefined {
		return this.#byDimension.get(dimensionId)
	}

	isOrbitDimension(dimensionId: string): boolean {
		return dimensionId === this.orbit.dimensionId
	}

	findCapturePlanet(orbitPos: Vec3): PlanetDefinition | undefined {
		let best: PlanetDefinition | undefined
		let bestDist = Number.POSITIVE_INFINITY
		for (const planet of this.#list) {
			const d = distance3(orbitPos, planet.orbit.center)
			if (d <= planet.orbit.captureRadius && d < bestDist) {
				best = planet
				bestDist = d
			}
		}
		return best
	}
}
