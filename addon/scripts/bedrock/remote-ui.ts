import { type Player, system } from "@minecraft/server"
import {
	ActionFormData,
	type ActionFormResponse,
	FormCancelationReason,
	ModalFormData,
	type ModalFormResponse,
} from "@minecraft/server-ui"
import type { LandmarkDefinition, PlanetDefinition } from "../core/types.ts"

const USER_BUSY_RETRY_TICKS = 6
const USER_BUSY_MAX_ATTEMPTS = 8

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
		player.sendMessage(
			"[world] Close chat or current menu first to open Space Navigation Remote.",
		)
	}
	return null
}

interface SpaceRemoteStatus {
	locationLabel: string
	planetLabel: string
	gravityLabel: string
	geoLabel: string
	altitudeY: number
	oxygenPercent: number
	hasSuit: boolean
	ridingRocket: boolean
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
	launchRocket: (player: Player) => void
	grantSpaceKit: (player: Player) => void
	getStatus: (player: Player) => SpaceRemoteStatus
}

function planetBadge(p: PlanetDefinition): string {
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
	return `${p.id.toUpperCase()} (${tags.join(" | ")})`
}

async function openPlanetsMenu(
	player: Player,
	deps: SpaceRemoteDeps,
): Promise<void> {
	const form = new ActionFormData()
		.title("Planets & Orbit")
		.body("Select destination:")
		.button("ORBIT (Zero-G View)")

	for (const p of deps.planets) {
		form.button(planetBadge(p))
	}
	form.button("< Back")

	const res = await showWhenReady(player, () => form.show(player))
	if (!res || res.canceled || res.selection === undefined) {
		return
	}
	if (res.selection === 0) {
		deps.goOrbit(player)
		return
	}
	const planetIndex = res.selection - 1
	if (planetIndex < deps.planets.length) {
		const target = deps.planets[planetIndex]
		if (target) {
			deps.landOnPlanet(player, target.id)
		}
		return
	}
	await openSpaceRemoteMenu(player, deps)
}

async function openLandmarksMenu(
	player: Player,
	deps: SpaceRemoteDeps,
): Promise<void> {
	const form = new ActionFormData()
		.title("World Landmarks & Bases")
		.body("Instant travel to landmarks and planetary outposts:")

	for (const lm of deps.landmarks) {
		form.button(`${lm.name}\n[${lm.planetId.toUpperCase()}]`)
	}
	form.button("< Back")

	const res = await showWhenReady(player, () => form.show(player))
	if (!res || res.canceled || res.selection === undefined) {
		return
	}
	if (res.selection < deps.landmarks.length) {
		const lm = deps.landmarks[res.selection]
		if (lm) {
			deps.gotoLandmark(player, lm.id)
		}
		return
	}
	await openSpaceRemoteMenu(player, deps)
}

async function openCoordsMenu(
	player: Player,
	deps: SpaceRemoteDeps,
): Promise<void> {
	const planetNames = deps.planets.map((p) => p.id.toUpperCase())
	const form = new ModalFormData()
		.title("Land by Coordinates")
		.dropdown("Target Planet", planetNames)
		.textField("Latitude (-90 to 90)", "48.86", { defaultValue: "48.86" })
		.textField("Longitude (-180 to 180)", "2.29", { defaultValue: "2.29" })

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
		player.sendMessage("[world] ERROR: invalid planet selection.")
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
		.title("Rocket & Space Kit")
		.body("Manage your spacecraft and gear:")
		.button("Deploy Rocket Here")
		.button("Ignite Boarded Rocket")
		.button("Grant Full Space Kit")
		.button("< Back")

	const res = await showWhenReady(player, () => form.show(player))
	if (!res || res.canceled || res.selection === undefined) {
		return
	}
	switch (res.selection) {
		case 0:
			deps.deployRocket(player)
			return
		case 1:
			deps.launchRocket(player)
			return
		case 2:
			deps.grantSpaceKit(player)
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
	const body = [
		`Planet: ${st.planetLabel}`,
		`Location: ${st.locationLabel}`,
		`Coordinates: ${st.geoLabel}`,
		`Altitude Y: ${st.altitudeY}`,
		`Gravity: ${st.gravityLabel}`,
		`Oxygen: ${st.oxygenPercent}%`,
		`Space Helmet: ${st.hasSuit ? "Equipped" : "Missing"}`,
		`Rocket: ${st.ridingRocket ? "Boarded" : "On foot"}`,
	].join("\n")

	const res = await showWhenReady(player, () =>
		new ActionFormData()
			.title("Environment Status")
			.body(body)
			.button("< Back")
			.show(player),
	)

	if (res && !res.canceled && res.selection === 0) {
		await openSpaceRemoteMenu(player, deps)
	}
}

export async function openSpaceRemoteMenu(
	player: Player,
	deps: SpaceRemoteDeps,
): Promise<void> {
	const st = deps.getStatus(player)
	const form = new ActionFormData()
		.title("Space Navigation Remote")
		.body(
			`${st.planetLabel} | g:${st.gravityLabel} | O2:${st.oxygenPercent}%${st.hasSuit ? " [SUIT]" : ""}`,
		)
		.button("Planets & Orbit")
		.button("World Landmarks & Bases")
		.button("Land by (lat, lon)")
		.button("Rocket & Space Kit")
		.button("Environment Status")

	const res = await showWhenReady(player, () => form.show(player))
	if (!res || res.canceled || res.selection === undefined) {
		return
	}

	switch (res.selection) {
		case 0:
			await openPlanetsMenu(player, deps)
			return
		case 1:
			await openLandmarksMenu(player, deps)
			return
		case 2:
			await openCoordsMenu(player, deps)
			return
		case 3:
			await openRocketKitMenu(player, deps)
			return
		case 4:
			await openStatusMenu(player, deps)
			return
	}
}
