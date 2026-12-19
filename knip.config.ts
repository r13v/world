import type { KnipConfig } from "knip"

export default {
	entry: [
		"addon/scripts/bedrock/main.ts",
		"addon/scripts/**/*.test.ts",
		"scripts/*.ts",
	],
	project: ["addon/scripts/**/*.ts", "scripts/*.ts"],
} satisfies KnipConfig
