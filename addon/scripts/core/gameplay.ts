import type { Vec3 } from "./types.ts"

export const OXYGEN_DOME_RADIUS = 25
export const METEORITE_SAFE_RADIUS = 45

export interface OxygenGeneratorPoint {
	dimensionId: string
	x: number
	y: number
	z: number
}

export function isInsideOxygenDome(
	dimensionId: string,
	pos: Vec3,
	generators: readonly OxygenGeneratorPoint[],
	radius = OXYGEN_DOME_RADIUS,
): boolean {
	const rSq = radius * radius
	for (const g of generators) {
		if (g.dimensionId !== dimensionId) {
			continue
		}
		const dx = pos.x - g.x
		const dy = pos.y - g.y
		const dz = pos.z - g.z
		if (dx * dx + dy * dy + dz * dz <= rSq) {
			return true
		}
	}
	return false
}

interface PassportMilestone {
	id: string
	kind: "cities" | "planets"
	threshold: number
	rewardItemId: string
	rewardCount: number
	titleKey: string
}

const PASSPORT_MILESTONES: readonly PassportMilestone[] = [
	{
		id: "cities_5",
		kind: "cities",
		threshold: 5,
		rewardItemId: "world:jetpack",
		rewardCount: 1,
		titleKey: "world.title.traveler",
	},
	{
		id: "planets_3",
		kind: "planets",
		threshold: 3,
		rewardItemId: "world:rover_placer",
		rewardCount: 1,
		titleKey: "world.title.astronaut",
	},
	{
		id: "planets_5",
		kind: "planets",
		threshold: 5,
		rewardItemId: "world:mining_laser",
		rewardCount: 1,
		titleKey: "world.title.captain",
	},
]

export interface PassportEvaluation {
	newlyUnlocked: PassportMilestone[]
	highestTitleKey: string | null
}

export function evaluatePassportRewards(
	citiesCount: number,
	planetsCount: number,
	alreadyClaimed: ReadonlySet<string>,
): PassportEvaluation {
	const newlyUnlocked: PassportMilestone[] = []
	let highestTitleKey: string | null = null

	for (const m of PASSPORT_MILESTONES) {
		const met =
			m.kind === "cities"
				? citiesCount >= m.threshold
				: planetsCount >= m.threshold
		if (!met) {
			continue
		}
		highestTitleKey = m.titleKey
		if (!alreadyClaimed.has(m.id)) {
			newlyUnlocked.push(m)
		}
	}

	return { newlyUnlocked, highestTitleKey }
}

export interface ExclusionZone2D {
	x: number
	z: number
	radius?: number
}

export function isSafeMeteoriteSpot(
	x: number,
	z: number,
	exclusions: readonly ExclusionZone2D[],
	minDistance = METEORITE_SAFE_RADIUS,
): boolean {
	for (const zone of exclusions) {
		const limit = (zone.radius ?? 0) + minDistance
		const dx = x - zone.x
		const dz = z - zone.z
		if (dx * dx + dz * dz < limit * limit) {
			return false
		}
	}
	return true
}

export type HotColdTier =
	"caught" | "burning" | "hot" | "warm" | "cold" | "freezing"

export function computeHotColdTier(distance: number): HotColdTier {
	if (distance < 3) {
		return "caught"
	}
	if (distance < 10) {
		return "burning"
	}
	if (distance < 22) {
		return "hot"
	}
	if (distance < 40) {
		return "warm"
	}
	if (distance < 70) {
		return "cold"
	}
	return "freezing"
}

export function isPeakReached(
	pos: Vec3,
	peak: { x: number; z: number; minY: number },
	radius = 16,
): boolean {
	const dx = pos.x - peak.x
	const dz = pos.z - peak.z
	return pos.y >= peak.minY && dx * dx + dz * dz <= radius * radius
}

const CITY_MERCHANT_ROLES: Record<string, string> = {
	paris: "baker",
	izhevsk: "master",
	batumi: "captain",
	gijon: "captain",
	moscow: "astronomer",
	tokyo: "watchmaker",
	london: "watchmaker",
	rome: "baker",
	newyork: "explorer",
	spb: "captain",
	sochi: "captain",
	vladivostok: "captain",
	tbilisi: "baker",
	madrid: "explorer",
	barcelona: "captain",
	giza: "explorer",
	beijing: "master",
	sydney: "captain",
}

const FALLBACK_ROLES = [
	"baker",
	"master",
	"captain",
	"watchmaker",
	"astronomer",
	"explorer",
] as const

export function getCityMerchantRole(cityId: string): string {
	const mapped = CITY_MERCHANT_ROLES[cityId]
	if (mapped) {
		return mapped
	}
	let hash = 0
	for (let i = 0; i < cityId.length; i += 1) {
		hash = (hash * 31 + cityId.charCodeAt(i)) >>> 0
	}
	return FALLBACK_ROLES[hash % FALLBACK_ROLES.length] ?? "explorer"
}
