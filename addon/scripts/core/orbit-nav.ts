import type { PlanetRegistry } from "./planet-registry.ts"
import { orbitPointToGeo } from "./projection.ts"
import type { GeoCoord, PlanetDefinition, Vec3 } from "./types.ts"

export interface OrbitTargetHit {
	planet: PlanetDefinition
	hitPoint: Vec3
	geo: GeoCoord
	distance: number
}

function intersectRaySphere(
	origin: Vec3,
	unitDir: Vec3,
	center: Vec3,
	radius: number,
): number | null {
	const ocx = origin.x - center.x
	const ocy = origin.y - center.y
	const ocz = origin.z - center.z

	const b = ocx * unitDir.x + ocy * unitDir.y + ocz * unitDir.z
	const c = ocx * ocx + ocy * ocy + ocz * ocz - radius * radius
	const disc = b * b - c
	if (disc < 0) {
		return null
	}

	const sqrtDisc = Math.sqrt(disc)
	const tNear = -b - sqrtDisc
	if (tNear > 0) {
		return tNear
	}
	const tFar = -b + sqrtDisc
	return tFar > 0 ? tFar : null
}

/**
 * Casts a ray from eyePos along viewDir in Orbit space and returns the nearest planet sphere hit
 * along with the exact geographic landing coordinates (lat, lon) on that sphere.
 */
export function raycastOrbitPlanet(
	registry: PlanetRegistry,
	eyePos: Vec3,
	viewDir: Vec3,
): OrbitTargetHit | undefined {
	const dirLen = Math.hypot(viewDir.x, viewDir.y, viewDir.z)
	if (dirLen < 1e-6) {
		return undefined
	}
	const unitDir: Vec3 = {
		x: viewDir.x / dirLen,
		y: viewDir.y / dirLen,
		z: viewDir.z / dirLen,
	}

	let best: OrbitTargetHit | undefined
	for (const planet of registry.all()) {
		const t = intersectRaySphere(
			eyePos,
			unitDir,
			planet.orbit.center,
			planet.orbit.radius,
		)
		if (t === null) {
			continue
		}
		if (best && t >= best.distance) {
			continue
		}
		const hitPoint: Vec3 = {
			x: eyePos.x + unitDir.x * t,
			y: eyePos.y + unitDir.y * t,
			z: eyePos.z + unitDir.z * t,
		}
		best = {
			planet,
			hitPoint,
			geo: orbitPointToGeo(planet, hitPoint),
			distance: t,
		}
	}
	return best
}
