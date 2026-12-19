import { spawnSync } from "node:child_process"
import path from "node:path"

const ROOT = process.cwd()
const DIST_DIR = path.join(ROOT, "dist", "addon")
const MCT_BIN = path.join(ROOT, "node_modules", ".bin", "mct")

const result = spawnSync(MCT_BIN, ["validate", "-i", DIST_DIR], {
	encoding: "utf8",
	env: { ...process.env, NODE_NO_WARNINGS: "1" },
})

const combined = `${result.stdout ?? ""}\n${result.stderr ?? ""}`
const trimmed = combined.trim()
if (trimmed.length > 0) {
	console.log(trimmed)
}

if (result.status !== 0) {
	process.exit(result.status ?? 1)
}

const match = combined.match(
	/Validation findings:\s*(\d+)\s+errors?,\s*(\d+)\s+warnings?/,
)
if (!match) {
	console.error(
		"validate-addon: could not parse mct validate findings summary.",
	)
	process.exit(1)
}

const errors = Number(match[1])
const warnings = Number(match[2])
if (errors > 0 || warnings > 0) {
	console.error(
		`validate-addon: failed with ${errors} error(s) and ${warnings} warning(s).`,
	)
	process.exit(1)
}
