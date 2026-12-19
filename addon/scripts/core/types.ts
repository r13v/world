export interface Vec3 {
	x: number
	y: number
	z: number
}

export interface GeoCoord {
	lat: number
	lon: number
}

export interface SurfacePoint {
	x: number
	z: number
}

interface PlanetBounds {
	minX: number
	maxX: number
	minZ: number
	maxZ: number
}

interface GeoBounds {
	minLat: number
	maxLat: number
	minLon: number
	maxLon: number
}

interface OrbitBodyConfig {
	entityId: string
	center: Vec3
	radius: number
	captureRadius: number
}

export interface PlanetDefinition {
	id: string
	dimensionId: string
	bounds: PlanetBounds
	geoBounds: GeoBounds
	atmosphereTopY: number
	landingY: number
	gravity: number
	breathable: boolean
	fogId?: string
	orbit: OrbitBodyConfig
}

export interface LandmarkDefinition {
	id: string
	name: string
	planetId: string
	lat: number
	lon: number
	kind: string
}

export interface LandmarksConfig {
	landmarks: LandmarkDefinition[]
}

export interface OrbitDimensionConfig {
	dimensionId: string
	spawn: Vec3
	fogId: string
	fogUserId: string
}

export interface PlanetsConfig {
	orbit: OrbitDimensionConfig
	planets: PlanetDefinition[]
}
