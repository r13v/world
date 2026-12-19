import type { KnipConfig } from "knip"

export default {
	entry: ["addon/scripts/bedrock/main.ts", "addon/scripts/**/*.test.ts"],
	project: ["addon/scripts/**/*.ts"],
} satisfies KnipConfig
