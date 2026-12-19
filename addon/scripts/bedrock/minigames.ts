import {
	EntityInventoryComponent,
	ItemStack,
	type Player,
	system,
	world,
} from "@minecraft/server"
import { computeHotColdTier, isPeakReached } from "../core/gameplay.ts"
import type { PlanetRegistry } from "../core/planet-registry.ts"
import { geoToSurface, surfaceToGeo } from "../core/projection.ts"
import type { LandmarkDefinition } from "../core/types.ts"

interface HideSeekState {
	kind: "hide_seek"
	cityId: string
	seekerId: string
	hidersRemaining: Set<string>
	hunting: boolean
	soloPractice: boolean
}

interface PeakRaceState {
	kind: "peak_race"
	targetNameKey: string
	dimensionId: string
	peakX: number
	peakZ: number
	minY: number
	beaconBuilt: boolean
}

type ActiveMinigame = HideSeekState | PeakRaceState

let activeGame: ActiveMinigame | null = null
let hideCountdownTimer: number | null = null

function grantOrDropItem(player: Player, itemId: string, count: number): void {
	const stack = new ItemStack(itemId, count)
	const inv = player.getComponent(EntityInventoryComponent.componentId)
	if (inv instanceof EntityInventoryComponent && inv.container) {
		const remainder = inv.container.addItem(stack)
		if (remainder) {
			try {
				player.dimension.spawnItem(remainder, player.location)
			} catch {
				// Best-effort drop.
			}
		}
		return
	}
	try {
		player.dimension.spawnItem(stack, player.location)
	} catch {
		// Best-effort drop.
	}
}

export function isMinigameActiveForPlayer(playerId: string): boolean {
	if (!activeGame) {
		return false
	}
	if (activeGame.kind === "hide_seek") {
		return (
			!activeGame.soloPractice &&
			activeGame.seekerId === playerId &&
			activeGame.hunting
		)
	}
	return true
}

export function stopActiveMinigame(announce = true): void {
	if (hideCountdownTimer !== null) {
		system.clearRun(hideCountdownTimer)
		hideCountdownTimer = null
	}
	if (!activeGame) {
		return
	}
	if (activeGame.kind === "hide_seek") {
		const seekerId = activeGame.seekerId
		const seeker = world
			.getAllPlayers()
			.find((p) => p.isValid && p.id === seekerId)
		if (seeker) {
			seeker.removeEffect("blindness")
			seeker.removeEffect("slowness")
			seeker.removeEffect("speed")
		}
	}
	activeGame = null
	if (announce) {
		world.sendMessage({ translate: "world.msg.mg_stopped" })
	}
}

export function startCityHideAndSeek(
	initiator: Player,
	cityId: string,
	teleportToCity: (player: Player, placeId: string) => void,
): void {
	stopActiveMinigame(false)
	const players = world.getAllPlayers().filter((p) => p.isValid)
	const hiders = new Set<string>()

	for (const p of players) {
		teleportToCity(p, cityId)
		if (p.id !== initiator.id) {
			hiders.add(p.id)
		}
	}

	const soloPractice = hiders.size === 0
	if (soloPractice) {
		initiator.sendMessage({ translate: "world.msg.mg_need_2" })
		activeGame = {
			kind: "hide_seek",
			cityId,
			seekerId: initiator.id,
			hidersRemaining: hiders,
			hunting: true,
			soloPractice: true,
		}
		return
	}

	activeGame = {
		kind: "hide_seek",
		cityId,
		seekerId: initiator.id,
		hidersRemaining: hiders,
		hunting: false,
		soloPractice: false,
	}

	// Freeze seeker briefly during 20s hide phase.
	initiator.addEffect("blindness", 400, { amplifier: 1, showParticles: false })
	initiator.addEffect("slowness", 400, { amplifier: 4, showParticles: false })

	world.sendMessage({
		translate: "world.msg.hs_start",
		with: {
			rawtext: [
				{ translate: `world.place.${cityId}` },
				{ text: initiator.name },
			],
		},
	})

	hideCountdownTimer = system.runTimeout(() => {
		hideCountdownTimer = null
		if (activeGame?.kind !== "hide_seek") {
			return
		}
		const hsGame = activeGame
		hsGame.hunting = true
		const seeker = world
			.getAllPlayers()
			.find((p) => p.isValid && p.id === hsGame.seekerId)
		if (seeker) {
			seeker.removeEffect("blindness")
			seeker.removeEffect("slowness")
			seeker.addEffect("speed", 6000, { amplifier: 0, showParticles: false })
			seeker.playSound("mob.enderdragon.growl", { volume: 0.6, pitch: 1.2 })
			world.sendMessage({
				translate: "world.msg.hs_hunt",
				with: [seeker.name],
			})
		}
	}, 400)
}

export function startPeakRace(
	kind: "everest" | "olympus",
	registry: PlanetRegistry,
	landmarksById: ReadonlyMap<string, LandmarkDefinition>,
	landOnPlanet: (
		player: Player,
		planetId: string,
		geo?: { lat: number; lon: number },
	) => void,
): void {
	stopActiveMinigame(false)

	let dimensionId: string
	let peakX: number
	let peakZ: number
	let startGeo: { lat: number; lon: number }
	let planetId: string
	let targetNameKey: string
	let defaultMinY: number

	if (kind === "everest") {
		const earth = registry.getById("earth")
		const everest = landmarksById.get("everest")
		if (!earth || !everest) {
			return
		}
		const pt = geoToSurface(earth, { lat: everest.lat, lon: everest.lon })
		dimensionId = earth.dimensionId
		planetId = "earth"
		peakX = Math.round(pt.x)
		peakZ = Math.round(pt.z)
		startGeo = { lat: everest.lat - 1.1, lon: everest.lon }
		targetNameKey = "world.place.everest"
		defaultMinY = 130
	} else {
		const mars = registry.getById("mars")
		if (!mars) {
			return
		}
		dimensionId = mars.dimensionId
		planetId = "mars"
		// True Olympus Mons giant shield volcano in tools/worldgen/internal/polygon/mars.go (-68, -58, Y ~124).
		peakX = -68
		peakZ = -58
		// Base camp ~45 blocks southeast of Olympus Mons summit so chunk streams quickly.
		startGeo = surfaceToGeo(mars, -34, -28)
		targetNameKey = "world.planet.mars"
		defaultMinY = 120
	}

	const players = world.getAllPlayers().filter((p) => p.isValid)
	for (const p of players) {
		landOnPlanet(p, planetId, startGeo)
	}

	activeGame = {
		kind: "peak_race",
		targetNameKey,
		dimensionId,
		peakX,
		peakZ,
		minY: defaultMinY,
		beaconBuilt: false,
	}

	world.sendMessage({
		translate: "world.msg.race_start",
		with: { rawtext: [{ translate: targetNameKey }] },
	})
}

function tryBuildSummitBeacon(game: PeakRaceState): void {
	try {
		const dim = world.getDimension(game.dimensionId)
		const top = dim.getTopmostBlock({ x: game.peakX, z: game.peakZ })
		if (!top) {
			return
		}
		const topY = top.location.y
		// Reuse existing summit beacon on Everest or repeat races instead of stacking towers.
		if (
			top.typeId === "minecraft:sea_lantern" ||
			top.typeId === "minecraft:gold_block"
		) {
			game.minY = Math.max(64, topY - 9)
			game.beaconBuilt = true
			return
		}
		for (let dy = 1; dy <= 5; dy += 1) {
			const b = dim.getBlock({ x: game.peakX, y: topY + dy, z: game.peakZ })
			if (b) {
				b.setType(dy === 5 ? "minecraft:sea_lantern" : "minecraft:gold_block")
			}
		}
		game.minY = Math.max(64, topY - 4)
		game.beaconBuilt = true
	} catch {
		// Summit chunk not loaded yet; retry automatically as climbers approach.
	}
}

export function tickMinigames(): void {
	if (!activeGame) {
		return
	}

	if (activeGame.kind === "hide_seek") {
		const hsGame = activeGame
		if (!hsGame.hunting) {
			return
		}
		const players = world.getAllPlayers().filter((p) => p.isValid)
		const seeker = players.find((p) => p.id === hsGame.seekerId)
		if (!seeker) {
			stopActiveMinigame(false)
			return
		}

		if (hsGame.soloPractice) {
			return
		}

		let nearestDist = Number.POSITIVE_INFINITY
		for (const hiderId of Array.from(hsGame.hidersRemaining)) {
			const hider = players.find((p) => p.id === hiderId)
			// Prune hiders who disconnected or left the match dimension so match stays winnable.
			if (!hider || hider.dimension.id !== seeker.dimension.id) {
				hsGame.hidersRemaining.delete(hiderId)
				continue
			}
			const dist = Math.hypot(
				hider.location.x - seeker.location.x,
				hider.location.y - seeker.location.y,
				hider.location.z - seeker.location.z,
			)
			if (dist < nearestDist) {
				nearestDist = dist
			}
			if (computeHotColdTier(dist) === "caught") {
				hsGame.hidersRemaining.delete(hiderId)
				seeker.playSound("random.levelup")
				hider.playSound("random.orb")
				world.sendMessage({
					translate: "world.msg.hs_caught",
					with: [seeker.name, hider.name, String(hsGame.hidersRemaining.size)],
				})
			}
		}

		if (hsGame.hidersRemaining.size === 0) {
			world.sendMessage({
				translate: "world.msg.hs_win",
				with: [seeker.name],
			})
			grantOrDropItem(seeker, "minecraft:emerald", 3)
			seeker.playSound("ui.toast.challenge_complete")
			stopActiveMinigame(false)
			return
		}

		if (Number.isFinite(nearestDist)) {
			const tier = computeHotColdTier(nearestDist)
			if (tier !== "caught") {
				seeker.onScreenDisplay.setActionBar({
					translate: `world.radar.${tier}`,
					with: [String(Math.round(nearestDist))],
				})
			}
		}
		return
	}

	if (activeGame.kind === "peak_race") {
		const game = activeGame
		if (!game.beaconBuilt) {
			tryBuildSummitBeacon(game)
		}
		const players = world
			.getAllPlayers()
			.filter((p) => p.isValid && p.dimension.id === game.dimensionId)
		for (const p of players) {
			const dist = Math.round(
				Math.hypot(p.location.x - game.peakX, p.location.z - game.peakZ),
			)
			p.onScreenDisplay.setActionBar(
				`PEAK: ${dist}m | Y:${Math.round(p.location.y)}/${game.minY}`,
			)
			if (
				isPeakReached(
					p.location,
					{ x: game.peakX, z: game.peakZ, minY: game.minY },
					16,
				)
			) {
				world.sendMessage({
					translate: "world.msg.race_win",
					with: {
						rawtext: [{ text: p.name }, { translate: game.targetNameKey }],
					},
				})
				grantOrDropItem(p, "minecraft:emerald", 5)
				grantOrDropItem(p, "minecraft:firework_rocket", 16)
				p.playSound("ui.toast.challenge_complete")
				stopActiveMinigame(false)
				return
			}
		}
	}
}
