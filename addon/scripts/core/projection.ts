import type { GeoCoord, PlanetDefinition, SurfacePoint, Vec3 } from "./types.ts"

const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value))
}

function wrapRange(value: number, min: number, max: number): number {
	const span = max - min
	const shifted = (((value - min) % span) + span) % span
	return min + shifted
}

function isGlobalLongitude(planet: PlanetDefinition): boolean {
	return (
		Math.abs(planet.geoBounds.minLon - -180) < 1e-6 &&
		Math.abs(planet.geoBounds.maxLon - 180) < 1e-6
	)
}

/**
 * Equirectangular projection from flat surface coordinates (x, z) to geographic (lat, lon).
 * North is -Z (+lat), South is +Z (-lat), West is -X (-lon), East is +X (+lon).
 */
export function surfaceToGeo(
	planet: PlanetDefinition,
	x: number,
	z: number,
): GeoCoord {
	const { minX, maxX, minZ, maxZ } = planet.bounds
	const { minLat, maxLat, minLon, maxLon } = planet.geoBounds

	const normX = isGlobalLongitude(planet)
		? (wrapRange(x, minX, maxX) - minX) / (maxX - minX)
		: clamp((x - minX) / (maxX - minX), 0, 1)

	const normZ = clamp((z - minZ) / (maxZ - minZ), 0, 1)

	const lon = minLon + normX * (maxLon - minLon)
	const lat = maxLat - normZ * (maxLat - minLat)

	return {
		lat: clamp(lat, -90, 90),
		lon: lon === 180 ? -180 : lon,
	}
}

/**
 * Inverse equirectangular projection from geographic (lat, lon) to flat surface (x, z).
 */
export function geoToSurface(
	planet: PlanetDefinition,
	geo: GeoCoord,
): SurfacePoint {
	const { minX, maxX, minZ, maxZ } = planet.bounds
	const { minLat, maxLat, minLon, maxLon } = planet.geoBounds

	const normLon = isGlobalLongitude(planet)
		? (wrapRange(geo.lon, -180, 180) - minLon) / (maxLon - minLon)
		: clamp((geo.lon - minLon) / (maxLon - minLon), 0, 1)

	const clampedLat = clamp(geo.lat, minLat, maxLat)
	const normLat = (maxLat - clampedLat) / (maxLat - minLat)

	return {
		x: minX + normLon * (maxX - minX),
		z: minZ + normLat * (maxZ - minZ),
	}
}

/**
 * Maps geographic (lat, lon) to a 3D offset vector on a sphere of the given radius
 * centered at the origin, matching our Orbit sphere orientation (+Y north, -Z prime meridian).
 */
export function geoToOrbitOffset(geo: GeoCoord, radius: number): Vec3 {
	const latRad = clamp(geo.lat, -90, 90) * DEG_TO_RAD
	const lonRad = geo.lon * DEG_TO_RAD
	const cosLat = Math.cos(latRad)

	return {
		x: radius * cosLat * Math.sin(lonRad),
		y: radius * Math.sin(latRad),
		z: -radius * cosLat * Math.cos(lonRad),
	}
}

/**
 * Converts a 3D position in Orbit space relative to the planet's center into (lat, lon).
 */
export function orbitPointToGeo(
	planet: PlanetDefinition,
	orbitPos: Vec3,
): GeoCoord {
	const dx = orbitPos.x - planet.orbit.center.x
	const dy = orbitPos.y - planet.orbit.center.y
	const dz = orbitPos.z - planet.orbit.center.z
	const r = Math.hypot(dx, dy, dz)
	if (r < 1e-6) {
		return { lat: 0, lon: 0 }
	}

	const lat = Math.asin(clamp(dy / r, -1, 1)) * RAD_TO_DEG
	const lon = Math.atan2(dx, -dz) * RAD_TO_DEG
	return { lat, lon }
}
