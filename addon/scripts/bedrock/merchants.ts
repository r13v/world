import {
	type Dimension,
	type Entity,
	EntityInventoryComponent,
	ItemStack,
	type Player,
	system,
} from "@minecraft/server"
import { ActionFormData, FormCancelationReason } from "@minecraft/server-ui"
import { getCityMerchantRole } from "../core/gameplay.ts"

export const CITY_MERCHANT_ENTITY_ID = "world:city_merchant"
const MERCHANT_CITY_PROP = "world:merchant_city"
const MERCHANT_ROLE_PROP = "world:merchant_role"

interface MerchantOffer {
	labelKey: string
	costItemId: string
	costNameKey: string
	costCount: number
	rewardItemId: string
	rewardCount: number
}

const OFFERS: readonly MerchantOffer[] = [
	{
		labelKey: "world.merchant.offer.food",
		costItemId: "minecraft:emerald",
		costNameKey: "world.item.emerald",
		costCount: 1,
		rewardItemId: "minecraft:golden_carrot",
		rewardCount: 4,
	},
	{
		labelKey: "world.merchant.offer.firework",
		costItemId: "minecraft:emerald",
		costNameKey: "world.item.emerald",
		costCount: 1,
		rewardItemId: "minecraft:firework_rocket",
		rewardCount: 16,
	},
	{
		labelKey: "world.merchant.offer.o2",
		costItemId: "minecraft:emerald",
		costNameKey: "world.item.emerald",
		costCount: 2,
		rewardItemId: "world:oxygen_generator",
		rewardCount: 1,
	},
	{
		labelKey: "world.merchant.offer.dog",
		costItemId: "minecraft:emerald",
		costNameKey: "world.item.emerald",
		costCount: 2,
		rewardItemId: "world:dog_whistle",
		rewardCount: 1,
	},
	{
		labelKey: "world.merchant.offer.jetpack",
		costItemId: "minecraft:emerald",
		costNameKey: "world.item.emerald",
		costCount: 4,
		rewardItemId: "world:jetpack",
		rewardCount: 1,
	},
	{
		labelKey: "world.merchant.offer.rover",
		costItemId: "minecraft:emerald",
		costNameKey: "world.item.emerald",
		costCount: 4,
		rewardItemId: "world:rover_placer",
		rewardCount: 1,
	},
	{
		labelKey: "world.merchant.offer.laser",
		costItemId: "world:mars_crystal",
		costNameKey: "world.item.mars_crystal",
		costCount: 3,
		rewardItemId: "world:mining_laser",
		rewardCount: 1,
	},
]

const ROLE_DISPLAY_RU: Record<string, string> = {
	baker: "Пекарь",
	master: "Мастер",
	captain: "Капитан",
	watchmaker: "Часовщик",
	astronomer: "Астроном",
	explorer: "Следопыт",
}

const DRY_LAND_OFFSETS: readonly [number, number][] = [
	[0, 0],
	[2, 0],
	[-2, 0],
	[0, 2],
	[0, -2],
	[4, 2],
	[-4, 2],
	[4, -2],
	[-4, -2],
]

export function spawnCityMerchant(
	dimension: Dimension,
	cityId: string,
	cityDisplayName: string,
	x: number,
	z: number,
): boolean {
	for (const [dx, dz] of DRY_LAND_OFFSETS) {
		const sx = x + dx
		const sz = z + dz
		try {
			const top = dimension.getTopmostBlock({ x: sx, z: sz })
			if (!top || top.isLiquid) {
				continue
			}
			const role = getCityMerchantRole(cityId)
			const merchant = dimension.spawnEntity(CITY_MERCHANT_ENTITY_ID, {
				x: sx + 0.5,
				y: top.location.y + 1,
				z: sz + 0.5,
			})
			merchant.setDynamicProperty(MERCHANT_CITY_PROP, cityId)
			merchant.setDynamicProperty(MERCHANT_ROLE_PROP, role)
			merchant.nameTag = `${ROLE_DISPLAY_RU[role] ?? "Торговец"} • ${cityDisplayName}`
			return true
		} catch {
			// Try next dry offset if obstructed.
		}
	}
	return false
}

function consumePlayerItems(
	player: Player,
	itemId: string,
	needed: number,
): boolean {
	const inv = player.getComponent(EntityInventoryComponent.componentId)
	if (!(inv instanceof EntityInventoryComponent) || !inv.container) {
		return false
	}

	let total = 0
	for (let i = 0; i < inv.container.size; i += 1) {
		const item = inv.container.getItem(i)
		if (item?.typeId === itemId) {
			total += item.amount
		}
	}
	if (total < needed) {
		return false
	}

	let remaining = needed
	for (let i = 0; i < inv.container.size && remaining > 0; i += 1) {
		const slot = inv.container.getSlot(i)
		const item = slot.getItem()
		if (!item || item.typeId !== itemId) {
			continue
		}
		if (item.amount <= remaining) {
			remaining -= item.amount
			slot.setItem(undefined)
		} else {
			slot.setItem(new ItemStack(itemId, item.amount - remaining))
			remaining = 0
		}
	}
	return true
}

function sleepTicks(ticks: number): Promise<void> {
	return new Promise((resolve) => {
		system.runTimeout(resolve, ticks)
	})
}

export async function openCityMerchantMenu(
	player: Player,
	merchant: Entity,
): Promise<void> {
	const cityIdRaw = merchant.getDynamicProperty(MERCHANT_CITY_PROP)
	const roleRaw = merchant.getDynamicProperty(MERCHANT_ROLE_PROP)
	const cityId = typeof cityIdRaw === "string" ? cityIdRaw : "moscow"
	const role = typeof roleRaw === "string" ? roleRaw : "explorer"

	const form = new ActionFormData()
		.title({
			rawtext: [
				{ translate: `world.merchant.role.${role}` },
				{ text: " • " },
				{ translate: `world.place.${cityId}` },
			],
		})
		.body({
			translate: "world.merchant.body",
			with: { rawtext: [{ translate: `world.place.${cityId}` }] },
		})

	for (const offer of OFFERS) {
		form.button({ translate: offer.labelKey })
	}

	let res = null
	for (let attempt = 0; attempt < 6; attempt += 1) {
		if (!player.isValid) {
			return
		}
		const shown = await form.show(player)
		if (
			!shown.canceled ||
			shown.cancelationReason !== FormCancelationReason.UserBusy
		) {
			res = shown
			break
		}
		await sleepTicks(6)
	}
	if (!player.isValid || !res || res.canceled || res.selection === undefined) {
		return
	}

	const chosen = OFFERS[res.selection]
	if (!chosen) {
		return
	}

	if (!consumePlayerItems(player, chosen.costItemId, chosen.costCount)) {
		player.sendMessage({
			translate: "world.merchant.need_item",
			with: {
				rawtext: [
					{ text: String(chosen.costCount) },
					{ translate: chosen.costNameKey },
				],
			},
		})
		player.playSound("mob.villager.no")
		return
	}

	const rewardStack = new ItemStack(chosen.rewardItemId, chosen.rewardCount)
	const inv = player.getComponent(EntityInventoryComponent.componentId)
	if (inv instanceof EntityInventoryComponent && inv.container) {
		const remainder = inv.container.addItem(rewardStack)
		if (remainder) {
			player.dimension.spawnItem(remainder, player.location)
		}
	} else {
		player.dimension.spawnItem(rewardStack, player.location)
	}

	player.sendMessage({
		translate: "world.merchant.bought",
		with: { rawtext: [{ translate: chosen.labelKey }] },
	})
	player.playSound("mob.villager.yes")
}
