import {
	BlockSignComponent,
	type Dimension,
	EntityInventoryComponent,
	ItemStack,
	type Player,
	world,
} from "@minecraft/server"
import { evaluatePassportRewards } from "../core/gameplay.ts"
import type { PlanetRegistry } from "../core/planet-registry.ts"
import { geoToSurface } from "../core/projection.ts"
import type { LandmarkDefinition } from "../core/types.ts"
import { spawnCityMerchant } from "./merchants.ts"

interface EarthCityPoint {
	id: string
	displayName: string
	x: number
	z: number
	radius: number
	hasCity: boolean
}

export interface NearestCity {
	id: string
	distance: number
	dirCode: "N" | "NE" | "E" | "SE" | "S" | "SW" | "W" | "NW"
}

const COMPASS_DIRS: readonly NearestCity["dirCode"][] = [
	"E",
	"SE",
	"S",
	"SW",
	"W",
	"NW",
	"N",
	"NE",
]

export function findNearestCities(
	x: number,
	z: number,
	cities: readonly EarthCityPoint[],
	limit = 5,
): NearestCity[] {
	const ranked = cities.map((c) => {
		const dx = c.x - x
		const dz = c.z - z
		const distance = Math.round(Math.hypot(dx, dz))
		const angle = Math.atan2(dz, dx)
		const octant = ((Math.round(angle / (Math.PI / 4)) % 8) + 8) % 8
		return {
			id: c.id,
			distance,
			dirCode: COMPASS_DIRS[octant] ?? "N",
		}
	})
	ranked.sort((a, b) => a.distance - b.distance)
	return ranked.slice(0, limit)
}

export function formatGeoCompact(lat: number, lon: number): string {
	const latHemi = lat >= 0 ? "N" : "S"
	const lonHemi = lon >= 0 ? "E" : "W"
	return `${Math.abs(lat).toFixed(1)}°${latHemi} ${Math.abs(lon).toFixed(1)}°${lonHemi}`
}

const CITY_POPULATED_PREFIX = "world:city_pop:"
const CITY_MERCHANT_PREFIX = "world:city_merchant:"
const PLAYER_VISITED_CITIES_PROP = "world:visited_cities"
const PLAYER_VISITED_PLANETS_PROP = "world:visited_planets"
const PLAYER_CLAIMED_REWARDS_PROP = "world:claimed_rewards"

const TITLE_BADGE_RU: Record<string, string> = {
	"world.title.traveler": "Путешественник",
	"world.title.astronaut": "Астронавт",
	"world.title.captain": "Космо-капитан",
}

const lastCityByPlayer = new Map<string, string>()

function parseVisitedSet(player: Player, prop: string): Set<string> {
	const raw = player.getDynamicProperty(prop)
	if (typeof raw !== "string" || raw.length === 0) {
		return new Set()
	}
	return new Set(raw.split(",").filter((v) => v.length > 0))
}

function saveVisitedSet(
	player: Player,
	prop: string,
	items: Set<string>,
): void {
	player.setDynamicProperty(prop, Array.from(items).join(","))
}

export function getExplorerCounts(player: Player): {
	cities: number
	planets: number
	titleKey: string | null
} {
	const cities = parseVisitedSet(player, PLAYER_VISITED_CITIES_PROP).size
	const planets = parseVisitedSet(player, PLAYER_VISITED_PLANETS_PROP).size
	const claimed = parseVisitedSet(player, PLAYER_CLAIMED_REWARDS_PROP)
	const evalRes = evaluatePassportRewards(cities, planets, claimed)
	return {
		cities,
		planets,
		titleKey: evalRes.highestTitleKey,
	}
}

export function syncExplorerNametag(player: Player): void {
	const cities = parseVisitedSet(player, PLAYER_VISITED_CITIES_PROP).size
	const planets = parseVisitedSet(player, PLAYER_VISITED_PLANETS_PROP).size
	const claimed = parseVisitedSet(player, PLAYER_CLAIMED_REWARDS_PROP)
	const { highestTitleKey } = evaluatePassportRewards(cities, planets, claimed)
	if (!highestTitleKey) {
		return
	}
	const badge = TITLE_BADGE_RU[highestTitleKey]
	if (!badge) {
		return
	}
	const expected = `[${badge}] ${player.name}`
	if (player.nameTag !== expected) {
		player.nameTag = expected
	}
}

function checkPassportRewards(player: Player): void {
	const cities = parseVisitedSet(player, PLAYER_VISITED_CITIES_PROP).size
	const planets = parseVisitedSet(player, PLAYER_VISITED_PLANETS_PROP).size
	const claimed = parseVisitedSet(player, PLAYER_CLAIMED_REWARDS_PROP)
	const { newlyUnlocked } = evaluatePassportRewards(cities, planets, claimed)

	syncExplorerNametag(player)

	if (newlyUnlocked.length === 0) {
		return
	}

	const inv = player.getComponent(EntityInventoryComponent.componentId)
	const container =
		inv instanceof EntityInventoryComponent ? inv.container : undefined

	for (const reward of newlyUnlocked) {
		claimed.add(reward.id)
		const stack = new ItemStack(reward.rewardItemId, reward.rewardCount)
		if (container) {
			const remainder = container.addItem(stack)
			if (remainder) {
				try {
					player.dimension.spawnItem(remainder, player.location)
				} catch {
					// Best-effort drop when inventory is full.
				}
			}
		} else {
			try {
				player.dimension.spawnItem(stack, player.location)
			} catch {
				// Best-effort drop.
			}
		}
		world.sendMessage({
			translate: "world.msg.passport_reward",
			with: {
				rawtext: [
					{ text: player.name },
					{ translate: reward.titleKey },
					{ translate: `item.${reward.rewardItemId}.name` },
				],
			},
		})
		player.playSound("ui.toast.challenge_complete")
	}
	saveVisitedSet(player, PLAYER_CLAIMED_REWARDS_PROP, claimed)
}

export function buildEarthCityIndex(
	registry: PlanetRegistry,
	places: readonly LandmarkDefinition[],
): EarthCityPoint[] {
	const earth = registry.getById("earth")
	if (!earth) {
		return []
	}
	const out: EarthCityPoint[] = []
	for (const lm of places) {
		if (lm.planetId !== "earth") {
			continue
		}
		const pt = geoToSurface(earth, { lat: lm.lat, lon: lm.lon })
		out.push({
			id: lm.id,
			displayName: lm.nameRu ?? lm.name,
			x: Math.round(pt.x),
			z: Math.round(pt.z),
			radius: lm.cityRadius ?? 22,
			hasCity: Boolean(lm.cityStyle && (lm.cityRadius ?? 0) > 0),
		})
	}
	return out
}

function populateCityOnce(dimension: Dimension, city: EarthCityPoint): void {
	const key = `${CITY_POPULATED_PREFIX}${city.id}`
	if (world.getDynamicProperty(key)) {
		return
	}

	const signX = city.x
	const signZ = city.z + 5
	const top = dimension.getTopmostBlock({ x: signX, z: signZ })
	if (!top) {
		return
	}

	// Place a waxed oak_sign with auto-translated city name on the center plaza pedestal.
	try {
		const signBlock = dimension.getBlock({
			x: signX,
			y: top.location.y + 1,
			z: signZ,
		})
		if (signBlock?.isAir) {
			signBlock.setType("minecraft:standing_sign")
			const signComp = signBlock.getComponent(BlockSignComponent.componentId)
			if (signComp instanceof BlockSignComponent) {
				signComp.setText({
					rawtext: [
						{ translate: `world.place.${city.id}` },
						{ text: "\n" },
						{ translate: "world.sign.footer" },
					],
				})
				signComp.setWaxed(true)
			}
		}
	} catch {
		// Sign placement is best-effort if chunk is still settling.
	}

	if (city.hasCity) {
		const villagerSpots: [number, number][] = [
			[city.x + 6, city.z + 2],
			[city.x - 6, city.z + 2],
			[city.x + 2, city.z - 6],
			[city.x - 2, city.z + 8],
			[city.x + 9, city.z - 9],
		]
		for (const [vx, vz] of villagerSpots) {
			const ground = dimension.getTopmostBlock({ x: vx, z: vz })
			if (ground && !ground.isLiquid) {
				try {
					dimension.spawnEntity("minecraft:villager_v2", {
						x: vx + 0.5,
						y: ground.location.y + 1,
						z: vz + 0.5,
					})
				} catch {
					// Skip individual spawn if obstructed.
				}
			}
		}

		const golemGround = dimension.getTopmostBlock({
			x: city.x - 5,
			z: city.z - 5,
		})
		if (golemGround && !golemGround.isLiquid) {
			try {
				dimension.spawnEntity("minecraft:iron_golem", {
					x: city.x - 4.5,
					y: golemGround.location.y + 1,
					z: city.z - 4.5,
				})
			} catch {
				// Best-effort town guardian.
			}
		}

		const catGround = dimension.getTopmostBlock({
			x: city.x + 4,
			z: city.z + 6,
		})
		if (catGround && !catGround.isLiquid) {
			try {
				dimension.spawnEntity("minecraft:cat", {
					x: city.x + 4.5,
					y: catGround.location.y + 1,
					z: city.z + 6.5,
				})
			} catch {
				// Best-effort town pet.
			}
		}
	}

	world.setDynamicProperty(key, true)
}

function populateCityMerchantOnce(
	dimension: Dimension,
	city: EarthCityPoint,
): void {
	const mKey = `${CITY_MERCHANT_PREFIX}${city.id}`
	if (world.getDynamicProperty(mKey)) {
		return
	}
	const spawned = spawnCityMerchant(
		dimension,
		city.id,
		city.displayName,
		city.x + 2,
		city.z + 5,
	)
	if (spawned) {
		world.setDynamicProperty(mKey, true)
	}
}

export function tickCityLifeAndDiscoveries(
	registry: PlanetRegistry,
	cities: readonly EarthCityPoint[],
): void {
	for (const player of world.getAllPlayers()) {
		if (!player.isValid) {
			continue
		}

		// Track planet discoveries and celebrate with the whole server!
		const planet = registry.getByDimension(player.dimension.id)
		if (planet) {
			const visitedPlanets = parseVisitedSet(
				player,
				PLAYER_VISITED_PLANETS_PROP,
			)
			if (!visitedPlanets.has(planet.id)) {
				visitedPlanets.add(planet.id)
				saveVisitedSet(player, PLAYER_VISITED_PLANETS_PROP, visitedPlanets)
				if (planet.id !== "earth") {
					world.sendMessage({
						translate: "world.msg.discovered_planet",
						with: {
							rawtext: [
								{ text: player.name },
								{ translate: `world.planet.${planet.id}` },
							],
						},
					})
					player.playSound("random.levelup")
				}
				checkPassportRewards(player)
			}
		}

		if (player.dimension.id !== "minecraft:overworld") {
			lastCityByPlayer.delete(player.id)
			continue
		}

		const loc = player.location
		let activeCity: EarthCityPoint | undefined
		for (const city of cities) {
			const triggerR = city.radius + 10
			const dx = loc.x - city.x
			const dz = loc.z - city.z
			if (Math.abs(dx) <= triggerR && Math.abs(dz) <= triggerR) {
				if (dx * dx + dz * dz <= triggerR * triggerR) {
					activeCity = city
					break
				}
			}
		}

		if (!activeCity) {
			lastCityByPlayer.delete(player.id)
			continue
		}

		populateCityOnce(player.dimension, activeCity)
		populateCityMerchantOnce(player.dimension, activeCity)

		if (lastCityByPlayer.get(player.id) !== activeCity.id) {
			lastCityByPlayer.set(player.id, activeCity.id)
			player.onScreenDisplay.setTitle({
				translate: `world.place.${activeCity.id}`,
			})

			const visitedCities = parseVisitedSet(player, PLAYER_VISITED_CITIES_PROP)
			if (!visitedCities.has(activeCity.id)) {
				visitedCities.add(activeCity.id)
				saveVisitedSet(player, PLAYER_VISITED_CITIES_PROP, visitedCities)
				player.sendMessage({
					translate: "world.msg.discovered_city",
					with: {
						rawtext: [{ translate: `world.place.${activeCity.id}` }],
					},
				})
				player.playSound("random.orb")
				checkPassportRewards(player)
			}
		}
	}
}
