import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import type { PlanetsConfig } from "./types.ts"

const ROOT = process.cwd()
const BP_DIR = path.join(ROOT, "addon", "packs", "BP")
const RP_DIR = path.join(ROOT, "addon", "packs", "RP")

function readJson<T>(filePath: string): T {
	return JSON.parse(readFileSync(filePath, "utf8")) as T
}

describe("Bedrock pack cross-file contracts", () => {
	it("aligns every planet orbit entity scale with config/planets.json radius / 10", () => {
		const cfg = readJson<PlanetsConfig>(
			path.join(ROOT, "config", "planets.json"),
		)
		const entityDir = path.join(BP_DIR, "entities")
		const entitiesById = new Map<
			string,
			{ scale?: number; spawnable?: boolean }
		>()

		for (const name of readdirSync(entityDir)) {
			if (!name.endsWith(".json")) {
				continue
			}
			const parsed = readJson<{
				"minecraft:entity": {
					description: { identifier: string; is_spawnable?: boolean }
					components?: { "minecraft:scale"?: { value: number } }
				}
			}>(path.join(entityDir, name))
			const entity = parsed["minecraft:entity"]
			entitiesById.set(entity.description.identifier, {
				scale: entity.components?.["minecraft:scale"]?.value,
				spawnable: entity.description.is_spawnable,
			})
		}

		for (const planet of cfg.planets) {
			const entry = entitiesById.get(planet.orbit.entityId)
			assert.ok(entry, `Missing BP entity for ${planet.orbit.entityId}`)
			const expectedScale = planet.orbit.radius / 10
			assert.ok(
				entry.scale !== undefined &&
					Math.abs(entry.scale - expectedScale) < 1e-6,
				`${planet.orbit.entityId} scale=${entry.scale} must match radius/10=${expectedScale}`,
			)
		}
	})

	it("ensures every shaped recipe output count fits within custom item max_stack_size", () => {
		const itemsDir = path.join(BP_DIR, "items")
		const stackSizes = new Map<string, number>()

		for (const name of readdirSync(itemsDir)) {
			if (!name.endsWith(".json")) {
				continue
			}
			const parsed = readJson<{
				"minecraft:item": {
					description: { identifier: string }
					components?: { "minecraft:max_stack_size"?: number }
				}
			}>(path.join(itemsDir, name))
			const item = parsed["minecraft:item"]
			stackSizes.set(
				item.description.identifier,
				item.components?.["minecraft:max_stack_size"] ?? 64,
			)
		}

		const recipesDir = path.join(BP_DIR, "recipes")
		for (const name of readdirSync(recipesDir)) {
			if (!name.endsWith(".json")) {
				continue
			}
			const parsed = readJson<{
				"minecraft:recipe_shaped"?: {
					result: { item: string; count?: number }
				}
			}>(path.join(recipesDir, name))
			const shaped = parsed["minecraft:recipe_shaped"]
			if (!shaped) {
				continue
			}
			const maxStack = stackSizes.get(shaped.result.item)
			if (maxStack !== undefined) {
				const count = shaped.result.count ?? 1
				assert.ok(
					count <= maxStack,
					`Recipe ${name} outputs ${count}x ${shaped.result.item} exceeding max_stack_size=${maxStack}`,
				)
			}
		}
	})

	it("requires minecraft:despawn on every mob entity", () => {
		const entityDir = path.join(BP_DIR, "entities")
		for (const name of readdirSync(entityDir)) {
			if (!name.endsWith(".json")) {
				continue
			}
			const parsed = readJson<{
				"minecraft:entity": {
					description: { identifier: string }
					components?: Record<string, unknown> & {
						"minecraft:type_family"?: { family?: string[] }
					}
				}
			}>(path.join(entityDir, name))
			const entity = parsed["minecraft:entity"]
			const families = entity.components?.["minecraft:type_family"]?.family
			if (!families?.includes("mob")) {
				continue
			}
			assert.ok(
				entity.components && "minecraft:despawn" in entity.components,
				`Mob entity ${entity.description.identifier} must declare minecraft:despawn`,
			)
		}
	})

	it("uses string arrays for textures in RP atlas JSON files", () => {
		for (const atlas of ["item_texture.json", "terrain_texture.json"]) {
			const parsed = readJson<{
				texture_data: Record<string, { textures: unknown }>
			}>(path.join(RP_DIR, "textures", atlas))
			for (const [key, def] of Object.entries(parsed.texture_data)) {
				assert.ok(
					Array.isArray(def.textures) &&
						def.textures.length > 0 &&
						def.textures.every((t) => typeof t === "string"),
					`${atlas} texture_data.${key}.textures must be a non-empty string array`,
				)
			}
		}
	})

	it("keeps en_US.lang and ru_RU.lang keys and placeholders in exact parity", () => {
		const parseLang = (file: string): Map<string, string> => {
			const map = new Map<string, string>()
			for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
				const trimmed = line.trim()
				if (!trimmed || trimmed.startsWith("#")) {
					continue
				}
				const eq = trimmed.indexOf("=")
				if (eq > 0) {
					map.set(trimmed.slice(0, eq), trimmed.slice(eq + 1))
				}
			}
			return map
		}
		const en = parseLang(path.join(RP_DIR, "texts", "en_US.lang"))
		const ru = parseLang(path.join(RP_DIR, "texts", "ru_RU.lang"))

		for (const [k, enVal] of en) {
			const ruVal = ru.get(k)
			assert.ok(ruVal !== undefined, `Missing RU translation for key ${k}`)
			const enPh = (enVal.match(/%\d+/g) ?? []).sort()
			const ruPh = (ruVal.match(/%\d+/g) ?? []).sort()
			assert.deepEqual(
				ruPh,
				enPh,
				`Placeholder mismatch between en_US and ru_RU for key ${k}`,
			)
		}
		for (const k of ru.keys()) {
			assert.ok(en.has(k), `Missing EN translation for key ${k}`)
		}
	})

	it("avoids literal lang keys in minecraft:boss.name", () => {
		const entityDir = path.join(BP_DIR, "entities")
		for (const name of readdirSync(entityDir)) {
			if (!name.endsWith(".json")) {
				continue
			}
			const parsed = readJson<{
				"minecraft:entity": {
					description: { identifier: string }
					components?: { "minecraft:boss"?: { name?: string } }
				}
			}>(path.join(entityDir, name))
			const bossName =
				parsed["minecraft:entity"].components?.["minecraft:boss"]?.name
			assert.ok(
				!bossName?.startsWith("entity."),
				`${name} minecraft:boss.name should be omitted so Bedrock translates entity.*.name`,
			)
		}
	})

	it("declares a BP/dimensions/*.json file for every custom dimension in config/planets.json", () => {
		const cfg = readJson<PlanetsConfig>(
			path.join(ROOT, "config", "planets.json"),
		)
		const dimDir = path.join(BP_DIR, "dimensions")
		const declared = new Set<string>()
		for (const name of readdirSync(dimDir)) {
			if (!name.endsWith(".json")) {
				continue
			}
			const parsed = readJson<{
				"minecraft:dimension"?: { description?: { identifier?: string } }
			}>(path.join(dimDir, name))
			const id = parsed["minecraft:dimension"]?.description?.identifier
			if (id) {
				declared.add(id)
			}
		}
		assert.ok(
			declared.has(cfg.orbit.dimensionId),
			`Missing BP/dimensions/*.json for orbit dimension ${cfg.orbit.dimensionId}`,
		)
		for (const planet of cfg.planets) {
			if (planet.dimensionId === "minecraft:overworld") {
				continue
			}
			assert.ok(
				declared.has(planet.dimensionId),
				`Missing BP/dimensions/*.json for planet dimension ${planet.dimensionId}`,
			)
		}
	})

	it("forbids removed minecraft:pushable in 1.26.60 BP entities and enforces 1.16.100 on RP fogs", () => {
		const entityDir = path.join(BP_DIR, "entities")
		for (const name of readdirSync(entityDir)) {
			if (!name.endsWith(".json")) {
				continue
			}
			const parsed = readJson<{
				"minecraft:entity"?: { components?: Record<string, unknown> }
			}>(path.join(entityDir, name))
			const comps = parsed["minecraft:entity"]?.components ?? {}
			assert.equal(
				"minecraft:pushable" in comps,
				false,
				`${name} must not declare minecraft:pushable (rejected by Bedrock 26.65 schema)`,
			)
		}

		const fogDir = path.join(RP_DIR, "fogs")
		for (const name of readdirSync(fogDir)) {
			if (!name.endsWith(".json")) {
				continue
			}
			const parsed = readJson<{ format_version?: string }>(
				path.join(fogDir, name),
			)
			assert.equal(
				parsed.format_version,
				"1.16.100",
				`${name} must use format_version 1.16.100 for Bedrock fog validation`,
			)
		}
	})
})
