import { defineComponent, type EntityId } from "./ecs.ts"
import type { GeoCoord, Vec3 } from "./types.ts"

export interface LocationComponent {
	dimensionId: string
	pos: Vec3
}

type BodyMode = "surface" | "orbit"

export interface BodyStateComponent {
	mode: BodyMode
	planetId: string | null
	lastGeo: GeoCoord
	transitionCooldownSeconds: number
}

export interface AtmosphereComponent {
	oxygen: number
	maxOxygen: number
	hasSuit: boolean
	inOxygenZone: boolean
	suffocating: boolean
	suffocationTickAccum: number
	heatTickAccum: number
}

export interface VehicleComponent {
	ridingRocket: boolean
	launching: boolean
	thrustSpeed: number
	targetPlanetId: string | null
	launchCeilingY: number
}

export interface ViewComponent {
	eyePos: Vec3
	dir: Vec3
}

export interface TelemetryComponent {
	hudCooldownSeconds: number
	targetedPlanetId: string | null
	targetedGeo: GeoCoord | null
}

export interface FlightIntentComponent {
	forceOrbit?: boolean
	targetPlanetId?: string
	landingGeo?: GeoCoord
}

export type EngineEffect =
	| {
			kind: "teleport"
			entityId: EntityId
			dimensionId: string
			pos: Vec3
			fade: boolean
			reason: string
	  }
	| {
			kind: "set-fog"
			entityId: EntityId
			fogId: string | null
	  }
	| {
			kind: "apply-orbit-zero-g"
			entityId: EntityId
	  }
	| {
			kind: "apply-gravity"
			entityId: EntityId
			gravityScale: number
	  }
	| {
			kind: "oxygen-alert"
			entityId: EntityId
			oxygen: number
			suffocating: boolean
	  }
	| {
			kind: "suffocation-damage"
			entityId: EntityId
			amount: number
	  }
	| {
			kind: "ambient-heat-damage"
			entityId: EntityId
			amount: number
	  }
	| {
			kind: "rocket-thrust"
			entityId: EntityId
			verticalSpeed: number
	  }
	| {
			kind: "hud-update"
			entityId: EntityId
			text: string
	  }

export const Location = defineComponent<LocationComponent>("Location")
export const BodyState = defineComponent<BodyStateComponent>("BodyState")
export const Atmosphere = defineComponent<AtmosphereComponent>("Atmosphere")
export const Vehicle = defineComponent<VehicleComponent>("Vehicle")
export const View = defineComponent<ViewComponent>("View")
export const Telemetry = defineComponent<TelemetryComponent>("Telemetry")
export const FlightIntent =
	defineComponent<FlightIntentComponent>("FlightIntent")
