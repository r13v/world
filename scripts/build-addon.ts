import { cp, mkdir, rm, stat } from "node:fs/promises"
import { homedir, userInfo } from "node:os"
import path from "node:path"
import { build } from "esbuild"

const ROOT = process.cwd()
const BP_SRC = path.join(ROOT, "addon", "packs", "BP")
const RP_SRC = path.join(ROOT, "addon", "packs", "RP")
const SCRIPT_ENTRY = path.join(ROOT, "addon", "scripts", "bedrock", "main.ts")
const DIST_DIR = path.join(ROOT, "dist", "addon")
const BP_DIST = path.join(DIST_DIR, "BP")
const RP_DIST = path.join(DIST_DIR, "RP")

const PACK_FOLDER_BP = "world_bp"
const PACK_FOLDER_RP = "world_rp"

async function pathExists(target: string): Promise<boolean> {
	try {
		await stat(target)
		return true
	} catch {
		return false
	}
}

function defaultMojangDir(): string {
	return path.join(
		homedir(),
		"Games",
		"bedrock-mac",
		"bottles",
		"Bedrock-Standalone",
		"drive_c",
		"users",
		userInfo().username,
		"AppData",
		"Roaming",
		"Minecraft Bedrock",
		"Users",
		"Shared",
		"games",
		"com.mojang",
	)
}

async function buildAddon(): Promise<{ hasRp: boolean }> {
	await rm(BP_DIST, { recursive: true, force: true })
	await mkdir(BP_DIST, { recursive: true })
	await cp(BP_SRC, BP_DIST, { recursive: true })

	await build({
		entryPoints: [SCRIPT_ENTRY],
		outfile: path.join(BP_DIST, "scripts", "main.js"),
		bundle: true,
		format: "esm",
		platform: "neutral",
		target: "es2022",
		sourcemap: false,
		external: ["@minecraft/server", "@minecraft/server-ui"],
	})

	const hasRp = await pathExists(RP_SRC)
	await rm(RP_DIST, { recursive: true, force: true })
	if (hasRp) {
		await mkdir(RP_DIST, { recursive: true })
		await cp(RP_SRC, RP_DIST, { recursive: true })
	}

	console.log(`Built Behavior Pack -> ${BP_DIST}`)
	if (hasRp) {
		console.log(`Built Resource Pack -> ${RP_DIST}`)
	}
	return { hasRp }
}

async function deployAddon(hasRp: boolean): Promise<void> {
	const mojangDir = process.env.BEDROCK_MOJANG_DIR ?? defaultMojangDir()
	if (!(await pathExists(mojangDir))) {
		throw new Error(
			`Bedrock com.mojang directory not found: ${mojangDir}. Set BEDROCK_MOJANG_DIR to override.`,
		)
	}

	const bpTarget = path.join(
		mojangDir,
		"development_behavior_packs",
		PACK_FOLDER_BP,
	)
	await rm(bpTarget, { recursive: true, force: true })
	await mkdir(path.dirname(bpTarget), { recursive: true })
	await cp(BP_DIST, bpTarget, { recursive: true })
	console.log(`Deployed Behavior Pack -> ${bpTarget}`)

	if (hasRp) {
		const rpTarget = path.join(
			mojangDir,
			"development_resource_packs",
			PACK_FOLDER_RP,
		)
		await rm(rpTarget, { recursive: true, force: true })
		await mkdir(path.dirname(rpTarget), { recursive: true })
		await cp(RP_DIST, rpTarget, { recursive: true })
		console.log(`Deployed Resource Pack -> ${rpTarget}`)
	}
}

const shouldDeploy = process.argv.includes("--deploy")
const { hasRp } = await buildAddon()
if (shouldDeploy) {
	await deployAddon(hasRp)
}
