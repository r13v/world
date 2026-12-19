import { type Player, type RawMessage, system, world } from "@minecraft/server"
import {
	ActionFormData,
	type ActionFormResponse,
	FormCancelationReason,
	ModalFormData,
	type ModalFormResponse,
} from "@minecraft/server-ui"
import type { LandmarkDefinition, PlanetDefinition } from "../core/types.ts"
import type { NearestCity } from "./city-life.ts"

const USER_BUSY_RETRY_TICKS = 6
const USER_BUSY_MAX_ATTEMPTS = 8

const REGIONS = ["russia", "europe", "americas", "asia", "space"] as const

function sleepTicks(ticks: number): Promise<void> {
	return new Promise((resolve) => {
		system.runTimeout(resolve, ticks)
	})
}

async function showWhenReady<T extends ActionFormResponse | ModalFormResponse>(
	player: Player,
	show: () => Promise<T>,
): Promise<T | null> {
	for (let attempt = 0; attempt < USER_BUSY_MAX_ATTEMPTS; attempt += 1) {
		if (!player.isValid) {
			return null
		}
		const res = await show()
		if (
			!res.canceled ||
			res.cancelationReason !== FormCancelationReason.UserBusy
		) {
			return res
		}
		await sleepTicks(USER_BUSY_RETRY_TICKS)
	}
	if (player.isValid) {
		player.sendMessage({ translate: "world.msg.busy" })
	}
	return null
}

interface SpaceRemoteStatus {
	planetId: string
	gravityLabel: string
	geoLabel: string
	altitudeY: number
	oxygenPercent: number
	hasSuit: boolean
	inOxygenZone: boolean
	ridingRocket: boolean
	discoveredCities: number
	discoveredPlanets: number
	totalPlanets: number
	titleKey: string | null
}

export interface SpaceRemoteDeps {
	planets: readonly PlanetDefinition[]
	landmarks: readonly LandmarkDefinition[]
	goOrbit: (player: Player) => void
	landOnPlanet: (
		player: Player,
		planetId: string,
		geo?: { lat: number; lon: number },
	) => void
	gotoLandmark: (player: Player, landmarkId: string) => void
	deployRocket: (player: Player) => void
	launchRocketTo: (player: Player, targetPlanetId: string) => void
	grantSpaceKit: (player: Player) => void
	grantM8GadgetsPack: (player: Player) => void
	toggleGameMode: (player: Player) => void
	teleportToFriend: (player: Player, target: Player) => void
	startHideAndSeek: (player: Player) => void
	startPeakRace: (kind: "everest" | "olympus") => void
	dropMeteorite: (player: Player) => void
	stopMinigame: () => void
	summonTitan: (player: Player) => void
	callSpaceDog: (player: Player) => void
	getNearestEarthCities: (player: Player) => NearestCity[]
	getGeoLabel: (player: Player) => string
	getStatus: (player: Player) => SpaceRemoteStatus
}

function planetButtonLabel(p: PlanetDefinition): RawMessage {
	const tags: string[] = [`${p.gravity}g`]
	if (!p.breathable) {
		tags.push("No O2")
	}
	if ((p.ambientDamagePerSecond ?? 0) > 0) {
		tags.push("HEAT")
	}
	if (p.gravity > 1.2) {
		tags.push("HEAVY")
	}
	return {
		rawtext: [
			{ translate: `world.planet.${p.id}` },
			{ text: ` (${tags.join(" | ")})` },
		],
	}
}

export async function openRocketDestinationMenu(
	player: Player,
	deps: SpaceRemoteDeps,
): Promise<void> {
	const form = new ActionFormData()
		.title({ translate: "world.ui.rocket.title" })
		.body({ translate: "world.ui.rocket.body" })

	for (const p of deps.planets) {
		form.button(planetButtonLabel(p))
	}
	form.button({ translate: "world.planet.orbit" })

	const res = await showWhenReady(player, () => form.show(player))
	if (!res || res.canceled || res.selection === undefined) {
		return
	}
	if (res.selection < deps.planets.length) {
		const target = deps.planets[res.selection]
		if (target) {
			deps.launchRocketTo(player, target.id)
		}
		return
	}
	deps.launchRocketTo(player, "orbit")
}

async function openPlanetsMenu(
	player: Player,
	deps: SpaceRemoteDeps,
): Promise<void> {
	const form = new ActionFormData()
		.title({ translate: "world.ui.planets.title" })
		.body({ translate: "world.ui.planets.body" })

	for (const p of deps.planets) {
		form.button(planetButtonLabel(p))
	}
	form.button({ translate: "world.planet.orbit" })
	form.button({ translate: "world.ui.btn.back" })

	const res = await showWhenReady(player, () => form.show(player))
	if (!res || res.canceled || res.selection === undefined) {
		return
	}
	if (res.selection < deps.planets.length) {
		const target = deps.planets[res.selection]
		if (target) {
			deps.landOnPlanet(player, target.id)
		}
		return
	}
	if (res.selection === deps.planets.length) {
		deps.goOrbit(player)
		return
	}
	await openSpaceRemoteMenu(player, deps)
}

async function openRegionCitiesMenu(
	player: Player,
	region: string,
	deps: SpaceRemoteDeps,
): Promise<void> {
	const items = deps.landmarks.filter((lm) => (lm.region ?? "asia") === region)
	const form = new ActionFormData()
		.title({ translate: `world.ui.region.${region}` })
		.body({ translate: "world.ui.planets.body" })

	for (const lm of items) {
		form.button({ translate: `world.place.${lm.id}` })
	}
	form.button({ translate: "world.ui.btn.back" })

	const res = await showWhenReady(player, () => form.show(player))
	if (!res || res.canceled || res.selection === undefined) {
		return
	}
	if (res.selection < items.length) {
		const lm = items[res.selection]
		if (lm) {
			deps.gotoLandmark(player, lm.id)
		}
		return
	}
	await openRegionsMenu(player, deps)
}

async function openRegionsMenu(
	player: Player,
	deps: SpaceRemoteDeps,
): Promise<void> {
	const form = new ActionFormData()
		.title({ translate: "world.ui.regions.title" })
		.body({ translate: "world.ui.regions.body" })

	for (const reg of REGIONS) {
		form.button({ translate: `world.ui.region.${reg}` })
	}
	form.button({ translate: "world.ui.btn.back" })

	const res = await showWhenReady(player, () => form.show(player))
	if (!res || res.canceled || res.selection === undefined) {
		return
	}
	const chosen = REGIONS[res.selection]
	if (chosen) {
		await openRegionCitiesMenu(player, chosen, deps)
		return
	}
	await openSpaceRemoteMenu(player, deps)
}

async function openFriendsMenu(
	player: Player,
	deps: SpaceRemoteDeps,
): Promise<void> {
	const others = world
		.getAllPlayers()
		.filter((p) => p.isValid && p.id !== player.id)

	const form = new ActionFormData()
		.title({ translate: "world.ui.friends.title" })
		.body(
			others.length > 0
				? { translate: "world.ui.friends.body" }
				: { translate: "world.ui.friends.none" },
		)

	for (const other of others) {
		form.button(other.name)
	}
	form.button({ translate: "world.ui.btn.back" })

	const res = await showWhenReady(player, () => form.show(player))
	if (!res || res.canceled || res.selection === undefined) {
		return
	}
	if (res.selection < others.length) {
		const target = others[res.selection]
		if (target?.isValid) {
			deps.teleportToFriend(player, target)
		}
		return
	}
	await openSpaceRemoteMenu(player, deps)
}

async function openCoordsMenu(
	player: Player,
	deps: SpaceRemoteDeps,
): Promise<void> {
	const planetNames = deps.planets.map((p) => ({
		translate: `world.planet.${p.id}`,
	}))
	const form = new ModalFormData()
		.title({ translate: "world.ui.coords.title" })
		.dropdown({ translate: "world.ui.coords.planet" }, planetNames)
		.textField({ translate: "world.ui.coords.lat" }, "56.85", {
			defaultValue: "56.85",
		})
		.textField({ translate: "world.ui.coords.lon" }, "53.21", {
			defaultValue: "53.21",
		})

	const res = await showWhenReady(player, () => form.show(player))
	if (!res || res.canceled || !res.formValues) {
		return
	}

	const planetIdx = Number(res.formValues[0] ?? 0)
	const latStr = String(res.formValues[1] ?? "").trim()
	const lonStr = String(res.formValues[2] ?? "").trim()
	const lat = Number(latStr)
	const lon = Number(lonStr)
	const planet = deps.planets[planetIdx]

	if (!planet) {
		return
	}
	if (
		latStr.length === 0 ||
		lonStr.length === 0 ||
		!Number.isFinite(lat) ||
		!Number.isFinite(lon) ||
		lat < -90 ||
		lat > 90 ||
		lon < -180 ||
		lon > 180
	) {
		player.sendMessage(
			"[world] ERROR: coordinates must be lat in [-90, 90], lon in [-180, 180].",
		)
		return
	}

	deps.landOnPlanet(player, planet.id, { lat, lon })
}

async function openRocketKitMenu(
	player: Player,
	deps: SpaceRemoteDeps,
): Promise<void> {
	const form = new ActionFormData()
		.title({ translate: "world.ui.kit.title" })
		.body({ translate: "world.ui.kit.body" })
		.button({ translate: "world.ui.kit.deploy" })
		.button({ translate: "world.ui.kit.launch" })
		.button({ translate: "world.ui.kit.grant" })
		.button({ translate: "world.ui.btn.back" })

	const res = await showWhenReady(player, () => form.show(player))
	if (!res || res.canceled || res.selection === undefined) {
		return
	}
	switch (res.selection) {
		case 0:
			deps.deployRocket(player)
			return
		case 1:
			await openRocketDestinationMenu(player, deps)
			return
		case 2:
			deps.grantSpaceKit(player)
			return
		default:
			await openSpaceRemoteMenu(player, deps)
	}
}

async function openMinigamesMenu(
	player: Player,
	deps: SpaceRemoteDeps,
): Promise<void> {
	const form = new ActionFormData()
		.title({ translate: "world.ui.minigames.title" })
		.body({ translate: "world.ui.minigames.body" })
		.button({ translate: "world.ui.minigames.hide_seek" })
		.button({ translate: "world.ui.minigames.race_everest" })
		.button({ translate: "world.ui.minigames.race_olympus" })
		.button({ translate: "world.ui.minigames.meteor" })
		.button({ translate: "world.ui.minigames.stop" })
		.button({ translate: "world.ui.btn.back" })

	const res = await showWhenReady(player, () => form.show(player))
	if (!res || res.canceled || res.selection === undefined) {
		return
	}
	switch (res.selection) {
		case 0:
			deps.startHideAndSeek(player)
			return
		case 1:
			deps.startPeakRace("everest")
			return
		case 2:
			deps.startPeakRace("olympus")
			return
		case 3:
			deps.dropMeteorite(player)
			return
		case 4:
			deps.stopMinigame()
			return
		default:
			await openSpaceRemoteMenu(player, deps)
	}
}

async function openAdventuresMenu(
	player: Player,
	deps: SpaceRemoteDeps,
): Promise<void> {
	const form = new ActionFormData()
		.title({ translate: "world.ui.adv.title" })
		.body({ translate: "world.ui.adv.body" })
		.button({ translate: "world.ui.adv.iss" })
		.button({ translate: "world.ui.adv.titan" })
		.button({ translate: "world.ui.adv.dog" })
		.button({ translate: "world.ui.adv.gadgets" })
		.button({ translate: "world.ui.btn.back" })

	const res = await showWhenReady(player, () => form.show(player))
	if (!res || res.canceled || res.selection === undefined) {
		return
	}
	switch (res.selection) {
		case 0:
			deps.goOrbit(player)
			return
		case 1:
			deps.summonTitan(player)
			return
		case 2:
			deps.callSpaceDog(player)
			return
		case 3:
			deps.grantM8GadgetsPack(player)
			return
		default:
			await openSpaceRemoteMenu(player, deps)
	}
}

async function openStatusMenu(
	player: Player,
	deps: SpaceRemoteDeps,
): Promise<void> {
	const st = deps.getStatus(player)
	let o2Tag = ""
	if (st.inOxygenZone) {
		o2Tag = " [O2 DOME]"
	} else if (st.hasSuit) {
		o2Tag = " [SUIT]"
	}
	const parts: RawMessage[] = [
		{ translate: `world.planet.${st.planetId}` },
		{
			text: `\nCoords: ${st.geoLabel} | Y: ${st.altitudeY}\nGravity: ${st.gravityLabel} | O2: ${st.oxygenPercent}%${o2Tag}\nPlanets: ${st.discoveredPlanets}/${st.totalPlanets} | Cities: ${st.discoveredCities}`,
		},
	]
	if (st.titleKey) {
		parts.push(
			{ text: "\nTitle: [" },
			{ translate: st.titleKey },
			{ text: "]" },
		)
	}
	const body: RawMessage = { rawtext: parts }

	const res = await showWhenReady(player, () =>
		new ActionFormData()
			.title({ translate: "world.ui.status.title" })
			.body(body)
			.button({ translate: "world.ui.btn.back" })
			.show(player),
	)

	if (res && !res.canceled && res.selection === 0) {
		await openSpaceRemoteMenu(player, deps)
	}
}

export async function openWorldMapMenu(
	player: Player,
	deps: SpaceRemoteDeps,
): Promise<void> {
	const st = deps.getStatus(player)
	const onEarth = st.planetId === "earth"
	const nearest = onEarth ? deps.getNearestEarthCities(player) : []
	const geoText = deps.getGeoLabel(player)

	const form = new ActionFormData()
		.title({ translate: "world.map.title" })
		.body(
			onEarth
				? {
						translate: "world.map.body",
						with: [geoText],
					}
				: {
						translate: "world.map.not_earth",
						with: { rawtext: [{ translate: `world.planet.${st.planetId}` }] },
					},
		)

	for (const city of nearest) {
		form.button({
			rawtext: [
				{ translate: `world.place.${city.id}` },
				{ text: ` (${city.distance}m ` },
				{ translate: `world.dir.${city.dirCode}` },
				{ text: ")" },
			],
		})
	}
	form.button({ translate: "world.map.all_regions" })

	const res = await showWhenReady(player, () => form.show(player))
	if (!res || res.canceled || res.selection === undefined) {
		return
	}
	if (res.selection < nearest.length) {
		const chosen = nearest[res.selection]
		if (chosen) {
			deps.gotoLandmark(player, chosen.id)
		}
		return
	}
	await openRegionsMenu(player, deps)
}

export async function openSpaceRemoteMenu(
	player: Player,
	deps: SpaceRemoteDeps,
): Promise<void> {
	const st = deps.getStatus(player)
	const form = new ActionFormData()
		.title({ translate: "world.ui.title" })
		.body({
			rawtext: [
				{ translate: `world.planet.${st.planetId}` },
				{
					text: ` | g:${st.gravityLabel} | O2:${st.oxygenPercent}% | ${st.discoveredPlanets}/${st.totalPlanets}`,
				},
			],
		})
		.button({ translate: "world.ui.btn.planets" })
		.button({ translate: "world.ui.btn.cities" })
		.button({ translate: "world.ui.btn.friends" })
		.button({ translate: "world.ui.btn.minigames" })
		.button({ translate: "world.ui.btn.adventures" })
		.button({ translate: "world.ui.btn.rocket" })
		.button({ translate: "world.ui.btn.mode" })
		.button({ translate: "world.ui.btn.coords" })
		.button({ translate: "world.ui.btn.status" })

	const res = await showWhenReady(player, () => form.show(player))
	if (!res || res.canceled || res.selection === undefined) {
		return
	}

	switch (res.selection) {
		case 0:
			await openPlanetsMenu(player, deps)
			return
		case 1:
			await openRegionsMenu(player, deps)
			return
		case 2:
			await openFriendsMenu(player, deps)
			return
		case 3:
			await openMinigamesMenu(player, deps)
			return
		case 4:
			await openAdventuresMenu(player, deps)
			return
		case 5:
			await openRocketKitMenu(player, deps)
			return
		case 6:
			deps.toggleGameMode(player)
			return
		case 7:
			await openCoordsMenu(player, deps)
			return
		case 8:
			await openStatusMenu(player, deps)
			return
	}
}
