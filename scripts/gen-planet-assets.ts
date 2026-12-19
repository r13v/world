import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { deflateSync, inflateSync } from "node:zlib"

const ROOT = process.cwd()
const BP_DIR = path.join(ROOT, "addon", "packs", "BP")
const RP_DIR = path.join(ROOT, "addon", "packs", "RP")
const MODELS_DIR = path.join(RP_DIR, "models", "entity")
const MODEL_PATH = path.join(MODELS_DIR, "planet_sphere.geo.json")
const ROCKET_MODEL_PATH = path.join(MODELS_DIR, "rocket.geo.json")
const TEXTURES_DIR = path.join(RP_DIR, "textures", "entity")
const BLOCK_TEXTURES_DIR = path.join(RP_DIR, "textures", "blocks")
const ITEM_TEXTURES_DIR = path.join(RP_DIR, "textures", "items")

const SPHERE_RADIUS_UNITS = 160 // 16 units = 1 block => 10-block radius (20-block diameter at scale 1.0)
const LON_SEGMENTS = 20
const LAT_SEGMENTS = 10
const TILE_DEPTH_UNITS = 10
const TEX_WIDTH = 256
const TEX_HEIGHT = 128

function round3(value: number): number {
	return Math.round(value * 1000) / 1000
}

interface FaceUv {
	uv: [number, number]
	uv_size: [number, number]
}

interface CubeDef {
	origin: [number, number, number]
	size: [number, number, number]
	pivot: [number, number, number]
	rotation: [number, number, number]
	uv: {
		north: FaceUv
		south: FaceUv
		east: FaceUv
		west: FaceUv
		up: FaceUv
		down: FaceUv
	}
}

function generateSphereGeo(): object {
	const cubes: CubeDef[] = []
	const dPhi = Math.PI / LAT_SEGMENTS
	const dTheta = (Math.PI * 2) / LON_SEGMENTS
	const tileH = 2 * SPHERE_RADIUS_UNITS * Math.tan(dPhi / 2) * 1.08

	for (let lat = 0; lat < LAT_SEGMENTS; lat += 1) {
		const latDeg = 90 - ((lat + 0.5) / LAT_SEGMENTS) * 180
		const latRad = (latDeg * Math.PI) / 180
		const cosLat = Math.cos(latRad)
		const tileW = Math.max(
			18,
			2 * SPHERE_RADIUS_UNITS * cosLat * Math.tan(dTheta / 2) * 1.12,
		)

		const v0 = round3((lat / LAT_SEGMENTS) * TEX_HEIGHT)
		const vSize = round3(TEX_HEIGHT / LAT_SEGMENTS)

		for (let lon = 0; lon < LON_SEGMENTS; lon += 1) {
			const lonDeg = ((lon + 0.5) / LON_SEGMENTS) * 360 - 180
			const u0 = round3((lon / LON_SEGMENTS) * TEX_WIDTH)
			const uSize = round3(TEX_WIDTH / LON_SEGMENTS)

			const faceUv: FaceUv = { uv: [u0, v0], uv_size: [uSize, vSize] }

			cubes.push({
				origin: [
					round3(-tileW / 2),
					round3(-tileH / 2),
					round3(-SPHERE_RADIUS_UNITS),
				],
				size: [round3(tileW), round3(tileH), TILE_DEPTH_UNITS],
				pivot: [0, 0, 0],
				rotation: [round3(latDeg), round3(lonDeg), 0],
				uv: {
					north: faceUv,
					south: faceUv,
					east: faceUv,
					west: faceUv,
					up: faceUv,
					down: faceUv,
				},
			})
		}
	}

	return {
		format_version: "1.12.0",
		"minecraft:geometry": [
			{
				description: {
					identifier: "geometry.world_planet_sphere",
					texture_width: TEX_WIDTH,
					texture_height: TEX_HEIGHT,
					visible_bounds_width: 256,
					visible_bounds_height: 256,
					visible_bounds_offset: [0, 0, 0],
				},
				bones: [
					{
						name: "planet",
						pivot: [0, 0, 0],
						cubes,
					},
				],
			},
		],
	}
}

const CRC_TABLE = (() => {
	const table = new Uint32Array(256)
	for (let n = 0; n < 256; n += 1) {
		let c = n
		for (let k = 0; k < 8; k += 1) {
			c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
		}
		table[n] = c >>> 0
	}
	return table
})()

function crc32(buffer: Uint8Array): number {
	let crc = 0xffffffff
	for (const byte of buffer) {
		crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8)
	}
	return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Buffer {
	const typeBytes = Buffer.from(type, "ascii")
	const len = Buffer.alloc(4)
	len.writeUInt32BE(data.length, 0)
	const crcInput = Buffer.concat([typeBytes, data])
	const crcBuf = Buffer.alloc(4)
	crcBuf.writeUInt32BE(crc32(crcInput), 0)
	return Buffer.concat([len, typeBytes, data, crcBuf])
}

function encodeRgbaPng(
	width: number,
	height: number,
	rgba: Uint8Array,
): Buffer {
	const raw = Buffer.alloc(height * (1 + width * 4))
	for (let y = 0; y < height; y += 1) {
		const rowOffset = y * (1 + width * 4)
		raw[rowOffset] = 0
		raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), rowOffset + 1)
	}

	const ihdr = Buffer.alloc(13)
	ihdr.writeUInt32BE(width, 0)
	ihdr.writeUInt32BE(height, 4)
	ihdr[8] = 8
	ihdr[9] = 6
	ihdr[10] = 0
	ihdr[11] = 0
	ihdr[12] = 0

	const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
	return Buffer.concat([
		signature,
		pngChunk("IHDR", ihdr),
		pngChunk("IDAT", deflateSync(raw, { level: 9 })),
		pngChunk("IEND", Buffer.alloc(0)),
	])
}

interface Blob {
	lat: number
	lon: number
	rx: number
	ry: number
	weight: number
}

const EARTH_BLOBS: Blob[] = [
	{ lat: 46, lon: -102, rx: 32, ry: 20, weight: 1.0 },
	{ lat: 24, lon: -102, rx: 12, ry: 12, weight: 0.7 },
	{ lat: 72, lon: -42, rx: 14, ry: 8, weight: 0.9 },
	{ lat: -14, lon: -60, rx: 17, ry: 22, weight: 1.0 },
	{ lat: -38, lon: -67, rx: 8, ry: 15, weight: 0.8 },
	{ lat: 51, lon: 14, rx: 22, ry: 12, weight: 0.9 },
	{ lat: 14, lon: 16, rx: 24, ry: 18, weight: 1.0 },
	{ lat: -14, lon: 24, rx: 14, ry: 18, weight: 0.95 },
	{ lat: 54, lon: 84, rx: 48, ry: 18, weight: 1.0 },
	{ lat: 30, lon: 98, rx: 28, ry: 18, weight: 0.95 },
	{ lat: 20, lon: 78, rx: 11, ry: 12, weight: 0.85 },
	{ lat: -25, lon: 134, rx: 18, ry: 11, weight: 0.95 },
]

function continentScore(lat: number, lon: number): number {
	let score = 0
	for (const b of EARTH_BLOBS) {
		let dLon = lon - b.lon
		if (dLon > 180) {
			dLon -= 360
		}
		if (dLon < -180) {
			dLon += 360
		}
		const dLat = lat - b.lat
		const distSq = (dLon / b.rx) ** 2 + (dLat / b.ry) ** 2
		score += b.weight * Math.exp(-distSq * 1.4)
	}
	const coastNoise =
		0.14 * Math.sin(lon * 0.19 + lat * 0.13) +
		0.09 * Math.cos(lon * 0.37 - lat * 0.29)
	return score + coastNoise
}

function sampleEarthRgb(lat: number, lon: number): [number, number, number] {
	let r: number
	let g: number
	let b: number

	if (Math.abs(lat) > 76 + 3 * Math.sin(lon * 0.15)) {
		r = 235
		g = 242
		b = 248
	} else {
		const land = continentScore(lat, lon)
		if (land > 0.52) {
			const arid = Math.abs(lat - 22) < 13 && lon > -15 && lon < 65 ? 1 : 0
			if (land > 1.05) {
				r = 148
				g = 136
				b = 118
			} else if (arid === 1) {
				r = 204
				g = 179
				b = 122
			} else {
				r = 56
				g = 132
				b = 64
			}
		} else if (land > 0.45) {
			r = 32
			g = 104
			b = 172
		} else {
			r = 16
			g = 56
			b = 128
		}
	}

	const cloud =
		Math.sin(lon * 0.11 + lat * 0.21) * Math.cos(lon * 0.07 - lat * 0.16)
	if (cloud > 0.62) {
		const alpha = Math.min(0.65, (cloud - 0.62) * 2.1)
		r = Math.round(r * (1 - alpha) + 245 * alpha)
		g = Math.round(g * (1 - alpha) + 248 * alpha)
		b = Math.round(b * (1 - alpha) + 255 * alpha)
	}

	return [r, g, b]
}

interface Crater {
	lat: number
	lon: number
	r: number
	dark: number
}

const MOON_FEATURES: Crater[] = [
	{ lat: 24, lon: -18, r: 28, dark: 38 },
	{ lat: 14, lon: 22, r: 22, dark: 34 },
	{ lat: -12, lon: -32, r: 20, dark: 30 },
	{ lat: 36, lon: 34, r: 16, dark: 28 },
	{ lat: -42, lon: -10, r: 9, dark: 24 },
	{ lat: 10, lon: -65, r: 11, dark: 22 },
	{ lat: -22, lon: 75, r: 12, dark: 26 },
	{ lat: 48, lon: 115, r: 14, dark: 24 },
	{ lat: -35, lon: 145, r: 10, dark: 22 },
	{ lat: 5, lon: -135, r: 13, dark: 25 },
]

function generateMoonTexture(): Buffer {
	const rgba = new Uint8Array(TEX_WIDTH * TEX_HEIGHT * 4)

	for (let y = 0; y < TEX_HEIGHT; y += 1) {
		const lat = 90 - ((y + 0.5) / TEX_HEIGHT) * 180
		for (let x = 0; x < TEX_WIDTH; x += 1) {
			const lon = ((x + 0.5) / TEX_WIDTH) * 360 - 180
			const idx = (y * TEX_WIDTH + x) * 4

			let shade =
				176 +
				12 * Math.sin(lon * 0.23 + lat * 0.17) +
				8 * Math.cos(lon * 0.41 - lat * 0.31)

			for (const f of MOON_FEATURES) {
				let dLon = lon - f.lon
				if (dLon > 180) {
					dLon -= 360
				}
				if (dLon < -180) {
					dLon += 360
				}
				const dist = Math.hypot(dLon, lat - f.lat)
				if (dist < f.r) {
					const t = dist / f.r
					shade -= f.dark * (1 - t * t)
				} else if (dist < f.r * 1.18) {
					shade += 10
				}
			}

			const clamped = Math.max(70, Math.min(220, Math.round(shade)))
			rgba[idx] = clamped
			rgba[idx + 1] = clamped
			rgba[idx + 2] = Math.min(225, clamped + 4)
			rgba[idx + 3] = 255
		}
	}

	return encodeRgbaPng(TEX_WIDTH, TEX_HEIGHT, rgba)
}

const MARS_FEATURES: Crater[] = [
	// Syrtis Major & Acidalia Planitia dark basaltic plains
	{ lat: 10, lon: 68, r: 26, dark: 46 },
	{ lat: 46, lon: -28, r: 34, dark: 38 },
	{ lat: -22, lon: -25, r: 28, dark: 34 },
	{ lat: -36, lon: 115, r: 24, dark: 32 },
	{ lat: 24, lon: 145, r: 22, dark: 28 },
	// Hellas Planitia impact basin & mid-scale craters
	{ lat: -42, lon: 70, r: 20, dark: -24 },
	{ lat: 18, lon: -134, r: 15, dark: -28 }, // Olympus Mons bright volcanic plateau
	{ lat: -8, lon: 138, r: 11, dark: 24 },
	{ lat: 32, lon: 12, r: 12, dark: 26 },
	{ lat: -52, lon: -120, r: 14, dark: 22 },
	{ lat: 4, lon: -165, r: 13, dark: 25 },
	{ lat: -28, lon: 35, r: 10, dark: 24 },
]

function hash2d(ix: number, iy: number): number {
	const h = Math.sin(ix * 127.1 + iy * 311.7) * 43758.5453123
	return h - Math.floor(h)
}

function valueNoise2d(x: number, y: number): number {
	const ix = Math.floor(x)
	const iy = Math.floor(y)
	const fx = x - ix
	const fy = y - iy
	const ux = fx * fx * (3 - 2 * fx)
	const uy = fy * fy * (3 - 2 * fy)
	const a = hash2d(ix, iy)
	const b = hash2d(ix + 1, iy)
	const c = hash2d(ix, iy + 1)
	const d = hash2d(ix + 1, iy + 1)
	return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy
}

function fbm2d(x: number, y: number): number {
	let sum = 0
	let amp = 0.5
	let freq = 1
	for (let i = 0; i < 4; i += 1) {
		sum += amp * (valueNoise2d(x * freq, y * freq) * 2 - 1)
		freq *= 2.05
		amp *= 0.5
	}
	return sum
}

function generateMarsTexture(): Buffer {
	const rgba = new Uint8Array(TEX_WIDTH * TEX_HEIGHT * 4)

	for (let y = 0; y < TEX_HEIGHT; y += 1) {
		const lat = 90 - ((y + 0.5) / TEX_HEIGHT) * 180
		const phi = ((90 - lat) * Math.PI) / 180
		for (let x = 0; x < TEX_WIDTH; x += 1) {
			const lon = ((x + 0.5) / TEX_WIDTH) * 360 - 180
			const theta = ((lon + 180) * Math.PI) / 180
			// Periodic sampling in longitude so the 180/-180 seam is invisible
			const nx = Math.cos(theta) * Math.sin(phi) * 3.4 + 10
			const ny = Math.sin(theta) * Math.sin(phi) * 3.4 + lat * 0.055 + 20
			const idx = (y * TEX_WIDTH + x) * 4

			const capEdge = 80 + 4.5 * fbm2d(nx * 1.1, ny * 1.1)
			if (Math.abs(lat) > capEdge) {
				// Martian polar ice caps with dusty margin
				const ice = Math.min(1, (Math.abs(lat) - capEdge) / 3.2)
				rgba[idx] = Math.round(212 + ice * 32)
				rgba[idx + 1] = Math.round(186 + ice * 54)
				rgba[idx + 2] = Math.round(172 + ice * 66)
				rgba[idx + 3] = 255
				continue
			}

			const regolith = fbm2d(nx * 1.6, ny * 1.6) * 26

			let darkShift = 0
			for (const f of MARS_FEATURES) {
				let dLon = lon - f.lon
				if (dLon > 180) {
					dLon -= 360
				}
				if (dLon < -180) {
					dLon += 360
				}
				const warp = fbm2d(nx * 1.2 + f.lon * 0.1, ny * 1.2 + f.lat * 0.1) * 7.5
				const dist = Math.hypot(dLon * 0.85, lat - f.lat) + warp
				if (dist < f.r) {
					const t = Math.max(0, dist) / f.r
					darkShift += f.dark * (1 - t * t)
				} else if (f.dark > 0 && dist < f.r * 1.15) {
					darkShift -= 5
				}
			}

			// Organic tapered Valles Marineris rift canyon
			let canyon = 0
			if (lon > -98 && lon < -40) {
				const t = (lon + 98) / 58
				const centerLat = -11.5 + 2.4 * Math.sin(t * Math.PI * 2.3)
				const halfWidth = Math.sin(t * Math.PI) * 3.8 + 0.6
				const dLat = Math.abs(lat - centerLat)
				if (dLat < halfWidth) {
					canyon = (1 - dLat / halfWidth) * 44
				}
			}

			const r = Math.max(
				84,
				Math.min(234, Math.round(196 + regolith - darkShift - canyon)),
			)
			const g = Math.max(
				42,
				Math.min(
					148,
					Math.round(98 + regolith * 0.65 - darkShift * 0.72 - canyon * 0.65),
				),
			)
			const b = Math.max(
				28,
				Math.min(
					104,
					Math.round(62 + regolith * 0.45 - darkShift * 0.55 - canyon * 0.45),
				),
			)

			rgba[idx] = r
			rgba[idx + 1] = g
			rgba[idx + 2] = b
			rgba[idx + 3] = 255
		}
	}

	return encodeRgbaPng(TEX_WIDTH, TEX_HEIGHT, rgba)
}

function generatePackIcon(): Buffer {
	const size = 64
	const rgba = new Uint8Array(size * size * 4)
	const cx = size / 2
	const cy = size / 2
	const radius = 24

	for (let y = 0; y < size; y += 1) {
		for (let x = 0; x < size; x += 1) {
			const idx = (y * size + x) * 4
			const dx = (x + 0.5 - cx) / radius
			const dy = (y + 0.5 - cy) / radius
			const rSq = dx * dx + dy * dy

			if (rSq <= 1) {
				const dz = Math.sqrt(1 - rSq)
				const lat = Math.asin(-dy) * (180 / Math.PI)
				const lon = Math.atan2(dx, dz) * (180 / Math.PI) + 15
				const [r, g, b] = sampleEarthRgb(lat, lon)
				const shade = Math.max(0.28, dx * -0.35 + -dy * 0.35 + dz * 0.85)
				rgba[idx] = Math.min(255, Math.round(r * shade))
				rgba[idx + 1] = Math.min(255, Math.round(g * shade))
				rgba[idx + 2] = Math.min(255, Math.round(b * shade))
				rgba[idx + 3] = 255
			} else {
				const star = ((x * 73 + y * 151) % 97 === 0 ? 210 : 8) as number
				rgba[idx] = star === 210 ? 210 : 5
				rgba[idx + 1] = star === 210 ? 220 : 8
				rgba[idx + 2] = star === 210 ? 245 : 20
				rgba[idx + 3] = 255
			}
		}
	}

	return encodeRgbaPng(size, size, rgba)
}

function generateRocketGeo(): object {
	const uvBox = (u: number, v: number): CubeDef["uv"] => {
		const f: FaceUv = { uv: [u, v], uv_size: [14, 14] }
		return { north: f, south: f, east: f, west: f, up: f, down: f }
	}
	const white = uvBox(1, 1)
	const red = uvBox(17, 1)
	const steel = uvBox(33, 1)
	const visor = uvBox(49, 1)

	const makeCube = (
		origin: [number, number, number],
		size: [number, number, number],
		uv: CubeDef["uv"],
	) => ({ origin, size, uv })

	const cubes = [
		// Engine nozzle bell
		makeCube([-5, 0, -5], [10, 8, 10], steel),
		// Lower booster ring (red accent)
		makeCube([-8, 8, -8], [16, 8, 16], red),
		// Main white hull
		makeCube([-8, 16, -8], [16, 28, 16], white),
		// Cockpit dark-blue window
		makeCube([-5, 32, -8.5], [10, 8, 1], visor),
		// Upper red band
		makeCube([-7, 44, -7], [14, 8, 14], red),
		// Tapered white nose cone
		makeCube([-5, 52, -5], [10, 10, 10], white),
		// Red tip + antenna
		makeCube([-3, 62, -3], [6, 8, 6], red),
		makeCube([-1, 70, -1], [2, 8, 2], steel),
		// 4 stabilizer fins
		makeCube([-14, 4, -2], [6, 16, 4], red),
		makeCube([8, 4, -2], [6, 16, 4], red),
		makeCube([-2, 4, -14], [4, 16, 6], red),
		makeCube([-2, 4, 8], [4, 16, 6], red),
	]

	return {
		format_version: "1.12.0",
		"minecraft:geometry": [
			{
				description: {
					identifier: "geometry.world_rocket",
					texture_width: 64,
					texture_height: 64,
					visible_bounds_width: 4,
					visible_bounds_height: 6,
					visible_bounds_offset: [0, 2.5, 0],
				},
				bones: [
					{
						name: "rocket",
						pivot: [0, 0, 0],
						cubes,
					},
				],
			},
		],
	}
}

function generateRocketTexture(): Buffer {
	const size = 64
	const rgba = new Uint8Array(size * size * 4)
	const swatches: [number, number, number][] = [
		[236, 240, 246], // 0..15: white hull
		[208, 44, 44], // 16..31: red fins/bands
		[74, 80, 92], // 32..47: dark steel nozzle
		[38, 140, 210], // 48..63: cockpit visor
	]
	for (let y = 0; y < size; y += 1) {
		for (let x = 0; x < size; x += 1) {
			const idx = (y * size + x) * 4
			const swatch = swatches[Math.min(3, Math.floor(x / 16))] ?? [
				236, 240, 246,
			]
			const panelShade = (x + y) % 8 === 0 ? -10 : 0
			rgba[idx] = Math.max(0, Math.min(255, swatch[0] + panelShade))
			rgba[idx + 1] = Math.max(0, Math.min(255, swatch[1] + panelShade))
			rgba[idx + 2] = Math.max(0, Math.min(255, swatch[2] + panelShade))
			rgba[idx + 3] = 255
		}
	}
	return encodeRgbaPng(size, size, rgba)
}

function renderPixelIcon(
	grid: string[],
	palette: Record<string, [number, number, number, number]>,
): Buffer {
	const size = 16
	const rgba = new Uint8Array(size * size * 4)
	for (let y = 0; y < size; y += 1) {
		const row = grid[y] ?? ""
		for (let x = 0; x < size; x += 1) {
			const ch = row[x] ?? "."
			const col = palette[ch] ?? [0, 0, 0, 0]
			const idx = (y * size + x) * 4
			rgba[idx] = col[0]
			rgba[idx + 1] = col[1]
			rgba[idx + 2] = col[2]
			rgba[idx + 3] = col[3]
		}
	}
	return encodeRgbaPng(size, size, rgba)
}

function generateItemIcons(): {
	rocketPlacer: Buffer
	flightComputer: Buffer
	spaceHelmet: Buffer
	spaceRemote: Buffer
	titaniumIngot: Buffer
	marsCrystal: Buffer
	sulfurCrystal: Buffer
	worldMap: Buffer
} {
	const p: Record<string, [number, number, number, number]> = {
		".": [0, 0, 0, 0],
		W: [238, 242, 248, 255],
		R: [216, 46, 46, 255],
		B: [46, 152, 224, 255],
		G: [82, 88, 102, 255],
		D: [24, 30, 44, 255],
		E: [54, 224, 132, 255],
		Y: [255, 194, 52, 255],
	}

	const rocketPlacer = renderPixelIcon(
		[
			".......R........",
			"......RRR.......",
			"......WWW.......",
			".....WWWWW......",
			".....WWBWW......",
			".....WWBWW......",
			".....WWWWW......",
			".....RRRRR......",
			"....RWWWWWR.....",
			"...RRWWWWWRR....",
			"...RRWWWWWRR....",
			"...R.GGGGG.R....",
			".....GGGGG......",
			"......YYY.......",
			".......Y........",
			"................",
		],
		p,
	)

	const flightComputer = renderPixelIcon(
		[
			"................",
			"..GGGGGGGGGGGG..",
			".GDDDDDDDDDDDDG.",
			".GDEEEEDDBBBBDG.",
			".GDEDDDDBBBBBGG.",
			".GDEEEEDDBBBBDG.",
			".GDDDDDDDDDDDDG.",
			".GDDDDDDDDDDDDG.",
			".GGRRGGEEGGYYGG.",
			".GDDDDDDDDDDDDG.",
			".GWWWWGWWWWWWWG.",
			".GDDDDDDDDDDDDG.",
			"..GGGGGGGGGGGG..",
			"................",
			"................",
			"................",
		],
		p,
	)

	const spaceHelmet = renderPixelIcon(
		[
			"................",
			"....WWWWWWWW....",
			"...WWWWWWWWWW...",
			"..WWWWWWWWWWWW..",
			"..WWBBBBBBBBWW..",
			"..WBBBBBBBBBBW..",
			"..WBBWWBBBBBBW..",
			"..WBBBBBBBBBBW..",
			"..WWBBBBBBBBWW..",
			"..WWWWWWWWWWWW..",
			"..WWGGGGGGGGWW..",
			"...WRRRRRRRRW...",
			"....GGGGGGGG....",
			"................",
			"................",
			"................",
		],
		p,
	)

	const spaceRemote = renderPixelIcon(
		[
			".......GG.......",
			".......GG.......",
			".......DD.......",
			"....GGGGGGGG....",
			"...GDDDDDDDDG...",
			"...GDBBBBBBDG...",
			"...GDBBWWBBDG...",
			"...GDBBBBBBDG...",
			"...GDDDDDDDDG...",
			"...GDRRGGYYDG...",
			"...GDDDDDDDDG...",
			"...GDEEGGEEDG...",
			"...GDDDDDDDDG...",
			"....GGGGGGGG....",
			"................",
			"................",
		],
		p,
	)

	const titaniumIngot = renderPixelIcon(
		[
			"................",
			"................",
			"................",
			".....WWWWWW.....",
			"...WWBBBBBBWW...",
			"..WBBBBBBBBGGW..",
			"..WBBWWWWBBGGW..",
			"..WBBBBBBBBGGW..",
			"..GGGGGGGGGGGW..",
			"...GGGGGGGGGG...",
			"....GGGGGGGG....",
			"................",
			"................",
			"................",
			"................",
			"................",
		],
		p,
	)

	const marsCrystal = renderPixelIcon(
		[
			"................",
			".......RR.......",
			"......RRRR......",
			".....RRWWRR.....",
			"....RRWWWRRR....",
			"....RRRRRRRR....",
			"...RRRRRRRRRR...",
			"...RRRRRDRRRR...",
			"....RRRRDRRR....",
			"....RRRRDRRR....",
			".....RRRDRR.....",
			"......RRDR......",
			".......RR.......",
			"................",
			"................",
			"................",
		],
		p,
	)

	const sulfurCrystal = renderPixelIcon(
		[
			"................",
			".......YY.......",
			"......YYYY......",
			".....YYWWYY.....",
			"....YYWWWYYY....",
			"...YYYYYYYYYY...",
			"...YYYYYYOYYY...",
			"....YYYYOYYY....",
			"....YYYYOYYY....",
			".....YYYOYY.....",
			"......YYOY......",
			".......YY.......",
			"................",
			"................",
			"................",
			"................",
		],
		p,
	)

	const worldMap = renderPixelIcon(
		[
			"................",
			".YYYYYYYYYYYYYY.",
			".YBBBBBBBBBBBBY.",
			".YBBEEBBBEEEEBY.",
			".YBEEBBBEEREEBY.",
			".YBBEBBBEEYYEBY.",
			".YBBBEEBBEEBBBY.",
			".YBBBEEBBEEBBBY.",
			".YBBBBBBBBBBEEY.",
			".YBBBBBBBBBBEEY.",
			".YWWWWWWWWWWWWY.",
			".YYYYYYYYYYYYYY.",
			"................",
			"................",
			"................",
			"................",
		],
		p,
	)

	return {
		rocketPlacer,
		flightComputer,
		spaceHelmet,
		spaceRemote,
		titaniumIngot,
		marsCrystal,
		sulfurCrystal,
		worldMap,
	}
}

function paeth(a: number, b: number, c: number): number {
	const p = a + b - c
	const pa = Math.abs(p - a)
	const pb = Math.abs(p - b)
	const pc = Math.abs(p - c)
	if (pa <= pb && pa <= pc) return a
	if (pb <= pc) return b
	return c
}

function decodeRgbaPng(buf: Buffer): {
	width: number
	height: number
	rgba: Uint8Array
} {
	let pos = 8
	let width = 0
	let height = 0
	let colorType = 6
	const idatParts: Buffer[] = []
	while (pos + 8 <= buf.length) {
		const len = buf.readUInt32BE(pos)
		const type = buf.subarray(pos + 4, pos + 8).toString("ascii")
		const data = buf.subarray(pos + 8, pos + 8 + len)
		if (type === "IHDR") {
			width = data.readUInt32BE(0)
			height = data.readUInt32BE(4)
			colorType = data[9] ?? 6
		} else if (type === "IDAT") {
			idatParts.push(data)
		} else if (type === "IEND") {
			break
		}
		pos += 12 + len
	}
	const raw = inflateSync(Buffer.concat(idatParts))
	const bpp = colorType === 2 ? 3 : 4
	const stride = width * bpp
	const recon = new Uint8Array(height * stride)
	for (let y = 0; y < height; y += 1) {
		const filter = raw[y * (stride + 1)] ?? 0
		const rowStart = y * (stride + 1) + 1
		const dstStart = y * stride
		for (let i = 0; i < stride; i += 1) {
			const x = raw[rowStart + i] ?? 0
			const a = i >= bpp ? (recon[dstStart + i - bpp] ?? 0) : 0
			const b = y > 0 ? (recon[dstStart - stride + i] ?? 0) : 0
			const c =
				y > 0 && i >= bpp ? (recon[dstStart - stride + i - bpp] ?? 0) : 0
			let val = x
			if (filter === 1) val = (x + a) & 0xff
			else if (filter === 2) val = (x + b) & 0xff
			else if (filter === 3) val = (x + ((a + b) >> 1)) & 0xff
			else if (filter === 4) val = (x + paeth(a, b, c)) & 0xff
			recon[dstStart + i] = val
		}
	}
	if (bpp === 4) {
		return { width, height, rgba: recon }
	}
	const rgba = new Uint8Array(width * height * 4)
	for (let i = 0; i < width * height; i += 1) {
		rgba[i * 4] = recon[i * 3] ?? 0
		rgba[i * 4 + 1] = recon[i * 3 + 1] ?? 0
		rgba[i * 4 + 2] = recon[i * 3 + 2] ?? 0
		rgba[i * 4 + 3] = 255
	}
	return { width, height, rgba }
}

function generateWorldMapGeo(): object {
	const frontFace: FaceUv = { uv: [0, 0], uv_size: [256, 128] }
	const edgeFace: FaceUv = { uv: [0, 0], uv_size: [4, 4] }
	return {
		format_version: "1.12.0",
		"minecraft:geometry": [
			{
				description: {
					identifier: "geometry.world_map",
					texture_width: 256,
					texture_height: 128,
					visible_bounds_width: 3,
					visible_bounds_height: 3,
					visible_bounds_offset: [0, 0.5, 0],
				},
				bones: [
					{
						name: "map_root",
						binding: "q.item_slot_to_bone_name(c.item_slot)",
						pivot: [0, 0, 0],
						cubes: [
							{
								origin: [-11, -5.5, -0.3],
								size: [22, 11, 0.6],
								uv: {
									north: frontFace,
									south: frontFace,
									east: edgeFace,
									west: edgeFace,
									up: edgeFace,
									down: edgeFace,
								},
							},
							{
								origin: [-11.5, 5.5, -0.6],
								size: [23, 1.0, 1.2],
								uv: {
									north: edgeFace,
									south: edgeFace,
									east: edgeFace,
									west: edgeFace,
									up: edgeFace,
									down: edgeFace,
								},
							},
							{
								origin: [-11.5, -6.5, -0.6],
								size: [23, 1.0, 1.2],
								uv: {
									north: edgeFace,
									south: edgeFace,
									east: edgeFace,
									west: edgeFace,
									up: edgeFace,
									down: edgeFace,
								},
							},
						],
					},
				],
			},
		],
	}
}

async function generateWorldMapTexture(): Promise<Buffer> {
	const earthPng = await readFile(path.join(TEXTURES_DIR, "planet_earth.png"))
	const src = decodeRgbaPng(earthPng)
	const width = TEX_WIDTH
	const height = TEX_HEIGHT
	const out = new Uint8Array(width * height * 4)

	for (let y = 0; y < height; y += 1) {
		const sy = Math.min(src.height - 1, Math.floor((y * src.height) / height))
		for (let x = 0; x < width; x += 1) {
			const sx = Math.min(src.width - 1, Math.floor((x * src.width) / width))
			const sIdx = (sy * src.width + sx) * 4
			const dIdx = (y * width + x) * 4
			out[dIdx] = src.rgba[sIdx] ?? 0
			out[dIdx + 1] = src.rgba[sIdx + 1] ?? 0
			out[dIdx + 2] = src.rgba[sIdx + 2] ?? 0
			out[dIdx + 3] = 255
		}
	}

	const setPx = (x: number, y: number, r: number, g: number, b: number) => {
		if (x < 0 || x >= width || y < 0 || y >= height) return
		const idx = (y * width + x) * 4
		out[idx] = r
		out[idx + 1] = g
		out[idx + 2] = b
		out[idx + 3] = 255
	}

	const blendPx = (
		x: number,
		y: number,
		r: number,
		g: number,
		b: number,
		alpha: number,
	) => {
		if (x < 0 || x >= width || y < 0 || y >= height) return
		const idx = (y * width + x) * 4
		out[idx] = Math.round((out[idx] ?? 0) * (1 - alpha) + r * alpha)
		out[idx + 1] = Math.round((out[idx + 1] ?? 0) * (1 - alpha) + g * alpha)
		out[idx + 2] = Math.round((out[idx + 2] ?? 0) * (1 - alpha) + b * alpha)
		out[idx + 3] = 255
	}

	// Subtle 30-degree latitude/longitude grid lines + equator highlight
	for (let lon = -150; lon <= 150; lon += 30) {
		const gx = Math.round(((lon + 180) / 360) * width)
		for (let y = 0; y < height; y += 1) {
			blendPx(gx, y, 255, 240, 190, lon === 0 ? 0.35 : 0.18)
		}
	}
	for (let lat = -60; lat <= 60; lat += 30) {
		const gy = Math.round(((90 - lat) / 180) * height)
		for (let x = 0; x < width; x += 1) {
			blendPx(x, gy, 255, 240, 190, lat === 0 ? 0.35 : 0.18)
		}
	}

	// Plot featured Earth cities/landmarks as bright crimson-gold pins
	const rawLandmarks = JSON.parse(
		await readFile(path.join(ROOT, "config", "landmarks.json"), "utf8"),
	) as { landmarks: { planetId: string; lat: number; lon: number }[] }
	for (const lm of rawLandmarks.landmarks) {
		if (lm.planetId !== "earth") continue
		const cx = Math.round(((lm.lon + 180) / 360) * (width - 1))
		const cy = Math.round(((90 - lm.lat) / 180) * (height - 1))
		setPx(cx, cy, 255, 236, 72)
		setPx(cx + 1, cy, 224, 36, 36)
		setPx(cx - 1, cy, 224, 36, 36)
		setPx(cx, cy + 1, 224, 36, 36)
		setPx(cx, cy - 1, 224, 36, 36)
	}

	// Parchment & gold scroll border
	const border = 3
	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			const edge = Math.min(x, y, width - 1 - x, height - 1 - y)
			if (edge < border) {
				if (edge === 0 || edge === border - 1) {
					setPx(x, y, 128, 86, 42)
				} else {
					setPx(x, y, 218, 184, 118)
				}
			}
		}
	}

	return encodeRgbaPng(width, height, out)
}

function generateVenusTexture(): Buffer {
	const rgba = new Uint8Array(TEX_WIDTH * TEX_HEIGHT * 4)
	for (let y = 0; y < TEX_HEIGHT; y += 1) {
		const lat = 90 - ((y + 0.5) / TEX_HEIGHT) * 180
		const phi = ((90 - lat) * Math.PI) / 180
		for (let x = 0; x < TEX_WIDTH; x += 1) {
			const lon = ((x + 0.5) / TEX_WIDTH) * 360 - 180
			const theta = ((lon + 180) * Math.PI) / 180
			const nx = Math.cos(theta) * Math.sin(phi) * 2.6 + 31
			const ny = Math.sin(theta) * Math.sin(phi) * 2.6 + lat * 0.09 + 17
			const swirl = fbm2d(nx, ny)
			const band = Math.sin(lat * 0.16 + swirl * 2.4) * 18 + swirl * 22
			const idx = (y * TEX_WIDTH + x) * 4
			rgba[idx] = Math.max(150, Math.min(248, Math.round(218 + band)))
			rgba[idx + 1] = Math.max(110, Math.min(220, Math.round(174 + band * 0.9)))
			rgba[idx + 2] = Math.max(40, Math.min(132, Math.round(78 + band * 0.6)))
			rgba[idx + 3] = 255
		}
	}
	return encodeRgbaPng(TEX_WIDTH, TEX_HEIGHT, rgba)
}

function generateJupiterTexture(): Buffer {
	const rgba = new Uint8Array(TEX_WIDTH * TEX_HEIGHT * 4)
	for (let y = 0; y < TEX_HEIGHT; y += 1) {
		const lat = 90 - ((y + 0.5) / TEX_HEIGHT) * 180
		const phi = ((90 - lat) * Math.PI) / 180
		for (let x = 0; x < TEX_WIDTH; x += 1) {
			const lon = ((x + 0.5) / TEX_WIDTH) * 360 - 180
			const theta = ((lon + 180) * Math.PI) / 180
			const nx = Math.cos(theta) * Math.sin(phi) * 4.2 + 53
			const ny = Math.sin(theta) * Math.sin(phi) * 4.2 + lat * 0.12 + 7
			const turb = fbm2d(nx, ny)
			const b = Math.sin((lat + turb * 5.5) * 0.24)
			const b2 = Math.cos((lat + turb * 3.0) * 0.48)
			let r = 204 + b * 28 + b2 * 12 + turb * 10
			let g = 158 + b * 32 + b2 * 14 + turb * 8
			let bl = 112 + b * 36 + b2 * 14 + turb * 6

			// Great Red Spot around lat -22, lon 30
			let dLon = lon - 30
			if (dLon > 180) dLon -= 360
			if (dLon < -180) dLon += 360
			const spotDist = Math.hypot(dLon / 18, (lat + 22) / 9)
			if (spotDist < 1) {
				const k = (1 - spotDist * spotDist) * 0.85
				r = r * (1 - k) + 214 * k
				g = g * (1 - k) + 84 * k
				bl = bl * (1 - k) + 52 * k
			}

			const idx = (y * TEX_WIDTH + x) * 4
			rgba[idx] = Math.max(80, Math.min(246, Math.round(r)))
			rgba[idx + 1] = Math.max(58, Math.min(232, Math.round(g)))
			rgba[idx + 2] = Math.max(42, Math.min(206, Math.round(bl)))
			rgba[idx + 3] = 255
		}
	}
	return encodeRgbaPng(TEX_WIDTH, TEX_HEIGHT, rgba)
}

function generateOreBlockTexture(
	baseRgb: [number, number, number],
	veinRgb: [number, number, number],
	seed: number,
): Buffer {
	const size = 16
	const rgba = new Uint8Array(size * size * 4)
	for (let y = 0; y < size; y += 1) {
		for (let x = 0; x < size; x += 1) {
			const idx = (y * size + x) * 4
			const grain = (hash2d(x + seed, y + seed * 3) - 0.5) * 28
			const vein = hash2d(
				Math.floor(x / 2) + seed * 7,
				Math.floor(y / 2) + seed * 11,
			)
			const sparkle = hash2d(x + seed * 13, y + seed * 17)
			const isVein = vein > 0.74 && sparkle > 0.35
			const rgb = isVein ? veinRgb : baseRgb
			const delta = isVein ? (sparkle - 0.5) * 34 : grain
			rgba[idx] = Math.max(0, Math.min(255, Math.round(rgb[0] + delta)))
			rgba[idx + 1] = Math.max(0, Math.min(255, Math.round(rgb[1] + delta)))
			rgba[idx + 2] = Math.max(0, Math.min(255, Math.round(rgb[2] + delta)))
			rgba[idx + 3] = 255
		}
	}
	return encodeRgbaPng(size, size, rgba)
}

function generateSwatchTexture(
	swatches: [
		[number, number, number],
		[number, number, number],
		[number, number, number],
		[number, number, number],
	],
): Buffer {
	const width = 64
	const height = 16
	const rgba = new Uint8Array(width * height * 4)
	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			const idx = (y * width + x) * 4
			const [r, g, b] = swatches[Math.min(3, Math.floor(x / 16))] ?? swatches[0]
			const shade = 0.88 + 0.12 * Math.sin(((x % 16) + y) * 0.45)
			rgba[idx] = Math.min(255, Math.round(r * shade))
			rgba[idx + 1] = Math.min(255, Math.round(g * shade))
			rgba[idx + 2] = Math.min(255, Math.round(b * shade))
			rgba[idx + 3] = 255
		}
	}
	return encodeRgbaPng(width, height, rgba)
}

function makeMobGeo(
	identifier: string,
	cubes: Pick<CubeDef, "origin" | "size" | "uv">[],
): object {
	return {
		format_version: "1.12.0",
		"minecraft:geometry": [
			{
				description: {
					identifier,
					texture_width: 64,
					texture_height: 16,
					visible_bounds_width: 3,
					visible_bounds_height: 3,
					visible_bounds_offset: [0, 1.2, 0],
				},
				bones: [{ name: "root", pivot: [0, 0, 0], cubes }],
			},
		],
	}
}

function generateMobAssets() {
	const uvBox = (u: number): CubeDef["uv"] => {
		const f: FaceUv = { uv: [u, 1], uv_size: [14, 14] }
		return { north: f, south: f, east: f, west: f, up: f, down: f }
	}
	const c0 = uvBox(1)
	const c1 = uvBox(17)
	const c2 = uvBox(33)
	const c3 = uvBox(49)

	const lunarWalkerGeo = makeMobGeo("geometry.world_lunar_walker", [
		{ origin: [-6, 0, -3], size: [4, 12, 6], uv: c0 },
		{ origin: [2, 0, -3], size: [4, 12, 6], uv: c0 },
		{ origin: [-7, 12, -5], size: [14, 14, 10], uv: c1 },
		{ origin: [-3, 16, -6], size: [6, 6, 2], uv: c3 },
		{ origin: [-11, 14, -3], size: [4, 12, 6], uv: c2 },
		{ origin: [7, 14, -3], size: [4, 12, 6], uv: c2 },
		{ origin: [-4, 26, -4], size: [8, 8, 8], uv: c1 },
		{ origin: [-3, 29, -5], size: [6, 2, 2], uv: c3 },
	])
	const lunarWalkerTex = generateSwatchTexture([
		[112, 122, 138],
		[152, 164, 184],
		[84, 96, 118],
		[72, 232, 255],
	])

	const marsStalkerGeo = makeMobGeo("geometry.world_mars_stalker", [
		{ origin: [-6, 5, -9], size: [12, 7, 18], uv: c0 },
		{ origin: [-5, 11, -7], size: [10, 3, 14], uv: c1 },
		{ origin: [-4, 6, -14], size: [8, 6, 6], uv: c1 },
		{ origin: [-3, 8, -15], size: [2, 2, 2], uv: c3 },
		{ origin: [1, 8, -15], size: [2, 2, 2], uv: c3 },
		{ origin: [-9, 0, -8], size: [3, 8, 3], uv: c2 },
		{ origin: [6, 0, -8], size: [3, 8, 3], uv: c2 },
		{ origin: [-9, 0, 5], size: [3, 8, 3], uv: c2 },
		{ origin: [6, 0, 5], size: [3, 8, 3], uv: c2 },
	])
	const marsStalkerTex = generateSwatchTexture([
		[154, 60, 40],
		[198, 92, 54],
		[92, 42, 34],
		[255, 224, 72],
	])

	const venusWispGeo = makeMobGeo("geometry.world_venus_wisp", [
		{ origin: [-4, 8, -4], size: [8, 12, 8], uv: c0 },
		{ origin: [-6, 12, -6], size: [12, 4, 12], uv: c1 },
		{ origin: [-3, 20, -3], size: [6, 4, 6], uv: c2 },
		{ origin: [-2, 13, -5], size: [4, 3, 1], uv: c3 },
		{ origin: [-10, 14, -2], size: [3, 3, 4], uv: c2 },
		{ origin: [7, 14, -2], size: [3, 3, 4], uv: c2 },
		{ origin: [-2, 4, -2], size: [4, 4, 4], uv: c2 },
	])
	const venusWispTex = generateSwatchTexture([
		[234, 184, 42],
		[204, 124, 24],
		[255, 232, 112],
		[255, 255, 230],
	])

	return {
		lunarWalkerGeo,
		lunarWalkerTex,
		marsStalkerGeo,
		marsStalkerTex,
		venusWispGeo,
		venusWispTex,
	}
}

await mkdir(MODELS_DIR, { recursive: true })
await mkdir(TEXTURES_DIR, { recursive: true })
await mkdir(BLOCK_TEXTURES_DIR, { recursive: true })
await mkdir(ITEM_TEXTURES_DIR, { recursive: true })

await writeFile(MODEL_PATH, `${JSON.stringify(generateSphereGeo())}\n`)
await writeFile(ROCKET_MODEL_PATH, `${JSON.stringify(generateRocketGeo())}\n`)

const mobs = generateMobAssets()
await writeFile(
	path.join(MODELS_DIR, "lunar_walker.geo.json"),
	`${JSON.stringify(mobs.lunarWalkerGeo)}\n`,
)
await writeFile(
	path.join(MODELS_DIR, "mars_stalker.geo.json"),
	`${JSON.stringify(mobs.marsStalkerGeo)}\n`,
)
await writeFile(
	path.join(MODELS_DIR, "venus_wisp.geo.json"),
	`${JSON.stringify(mobs.venusWispGeo)}\n`,
)
await writeFile(
	path.join(MODELS_DIR, "world_map.geo.json"),
	`${JSON.stringify(generateWorldMapGeo())}\n`,
)

await writeFile(
	path.join(TEXTURES_DIR, "planet_moon.png"),
	generateMoonTexture(),
)
await writeFile(
	path.join(TEXTURES_DIR, "planet_mars.png"),
	generateMarsTexture(),
)
await writeFile(
	path.join(TEXTURES_DIR, "planet_venus.png"),
	generateVenusTexture(),
)
await writeFile(
	path.join(TEXTURES_DIR, "planet_jupiter.png"),
	generateJupiterTexture(),
)
await writeFile(path.join(TEXTURES_DIR, "rocket.png"), generateRocketTexture())
await writeFile(
	path.join(TEXTURES_DIR, "lunar_walker.png"),
	mobs.lunarWalkerTex,
)
await writeFile(
	path.join(TEXTURES_DIR, "mars_stalker.png"),
	mobs.marsStalkerTex,
)
await writeFile(path.join(TEXTURES_DIR, "venus_wisp.png"), mobs.venusWispTex)
await writeFile(
	path.join(TEXTURES_DIR, "world_map.png"),
	await generateWorldMapTexture(),
)

await writeFile(
	path.join(BLOCK_TEXTURES_DIR, "lunar_titanium_ore.png"),
	generateOreBlockTexture([148, 152, 160], [104, 214, 255], 11),
)
await writeFile(
	path.join(BLOCK_TEXTURES_DIR, "mars_crimson_ore.png"),
	generateOreBlockTexture([166, 86, 56], [248, 48, 72], 23),
)
await writeFile(
	path.join(BLOCK_TEXTURES_DIR, "venus_sulfur_ore.png"),
	generateOreBlockTexture([62, 58, 66], [248, 224, 52], 37),
)

const icons = generateItemIcons()
await writeFile(
	path.join(ITEM_TEXTURES_DIR, "rocket_placer.png"),
	icons.rocketPlacer,
)
await writeFile(
	path.join(ITEM_TEXTURES_DIR, "flight_computer.png"),
	icons.flightComputer,
)
await writeFile(
	path.join(ITEM_TEXTURES_DIR, "space_helmet.png"),
	icons.spaceHelmet,
)
await writeFile(
	path.join(ITEM_TEXTURES_DIR, "space_remote.png"),
	icons.spaceRemote,
)
await writeFile(
	path.join(ITEM_TEXTURES_DIR, "titanium_ingot.png"),
	icons.titaniumIngot,
)
await writeFile(
	path.join(ITEM_TEXTURES_DIR, "mars_crystal.png"),
	icons.marsCrystal,
)
await writeFile(
	path.join(ITEM_TEXTURES_DIR, "sulfur_crystal.png"),
	icons.sulfurCrystal,
)
await writeFile(path.join(ITEM_TEXTURES_DIR, "world_map.png"), icons.worldMap)

const iconPng = generatePackIcon()
await writeFile(path.join(BP_DIR, "pack_icon.png"), iconPng)
await writeFile(path.join(RP_DIR, "pack_icon.png"), iconPng)

async function generateLangFiles(): Promise<void> {
	const rawLandmarks = JSON.parse(
		await readFile(path.join(ROOT, "config", "landmarks.json"), "utf8"),
	) as { landmarks: { id: string; name: string; nameRu?: string }[] }
	const rawCities = JSON.parse(
		await readFile(path.join(ROOT, "config", "cities.json"), "utf8"),
	) as { landmarks: { id: string; name: string; nameRu?: string }[] }
	const allPlaces = [...rawLandmarks.landmarks, ...rawCities.landmarks]

	const enLines = [
		"entity.world:rocket.name=Orbital Rocket",
		"entity.world:planet_earth.name=Earth",
		"entity.world:planet_moon.name=Moon",
		"entity.world:planet_mars.name=Mars",
		"entity.world:planet_venus.name=Venus",
		"entity.world:planet_jupiter.name=Jupiter",
		"entity.world:lunar_walker.name=Lunar Walker",
		"entity.world:mars_stalker.name=Martian Stalker",
		"entity.world:venus_wisp.name=Venusian Wisp",
		"action.interact.world_board_rocket=Board Rocket",
		"item.world:rocket_placer.name=Deployable Rocket",
		"item.world:flight_computer.name=Flight Computer",
		"item.world:space_helmet.name=Space Suit Helmet",
		"item.world:space_remote.name=Space Navigation Remote",
		"item.world:world_map.name=World Map of Earth",
		"item.world:titanium_ingot.name=Lunar Titanium Ingot",
		"item.world:mars_crystal.name=Martian Crimson Crystal",
		"item.world:sulfur_crystal.name=Venusian Sulfur Crystal",
		"tile.world:lunar_titanium_ore.name=Lunar Titanium Ore",
		"tile.world:mars_crimson_ore.name=Martian Crimson Ore",
		"tile.world:venus_sulfur_ore.name=Venusian Sulfur Ore",
		"world.planet.earth=Earth",
		"world.planet.moon=Moon",
		"world.planet.mars=Mars",
		"world.planet.venus=Venus",
		"world.planet.jupiter=Jupiter",
		"world.planet.orbit=Orbit (Space View)",
		"world.ui.title=Space Navigation Remote",
		"world.ui.btn.planets=Planets & Space",
		"world.ui.btn.cities=Cities & Landmarks",
		"world.ui.btn.friends=Teleport to Friend",
		"world.ui.btn.rocket=Rocket & Space Kit",
		"world.ui.btn.coords=Land by (lat, lon)",
		"world.ui.btn.mode=Switch Creative / Survival",
		"world.ui.btn.status=Explorer Status",
		"world.ui.btn.back=< Back",
		"world.ui.planets.title=Choose Planet",
		"world.ui.planets.body=Select a planet to travel to:",
		"world.ui.rocket.title=Rocket Launch Control",
		"world.ui.rocket.body=Choose destination planet for liftoff (nearby friends fly together!):",
		"world.ui.regions.title=Cities & Landmarks",
		"world.ui.regions.body=Choose a region:",
		"world.ui.region.russia=Russia & Neighbors",
		"world.ui.region.europe=Europe",
		"world.ui.region.americas=Americas",
		"world.ui.region.asia=Asia, Africa & Oceania",
		"world.ui.region.space=Space Outposts",
		"world.ui.friends.title=Teleport to Friend",
		"world.ui.friends.body=Pick an online player to join:",
		"world.ui.friends.none=No other players online right now.",
		"world.ui.kit.title=Rocket & Space Kit",
		"world.ui.kit.body=Build a launchpad (Iron Block + 4 Redstone Blocks) or use quick actions:",
		"world.ui.kit.deploy=Deploy Rocket Here",
		"world.ui.kit.launch=Launch Boarded Rocket",
		"world.ui.kit.grant=Grant Full Space Kit",
		"world.ui.coords.title=Land by Coordinates",
		"world.ui.coords.planet=Target Planet",
		"world.ui.coords.lat=Latitude (-90 to 90)",
		"world.ui.coords.lon=Longitude (-180 to 180)",
		"world.ui.status.title=Explorer Status",
		"world.msg.welcome=Welcome! Use your Space Navigation Remote to explore Earth, cities, and planets!",
		"world.msg.launchpad_built=Launchpad activated! Rocket assembled — board it to choose your planet!",
		"world.msg.rocket_deployed=Rocket deployed! Board it and use Flight Computer, Remote, or /world:launch.",
		"world.msg.board_first=Board a rocket first (place one or build a launchpad: Iron Block + 4 Redstone Blocks).",
		"world.msg.countdown=Liftoff to %1 in %2...",
		"world.msg.liftoff=IGNITION! Launching to %1!",
		"world.msg.discovered_planet=%1 discovered %2!",
		"world.msg.discovered_city=Welcome to %1!",
		"world.msg.kit_granted=Granted Space Kit: Rocket, Flight Computer, Space Helmet, Navigation Remote.",
		"world.msg.mode_creative=Game mode switched to Creative.",
		"world.msg.mode_survival=Game mode switched to Survival.",
		"world.msg.no_oxygen=WARNING: No oxygen — equip Space Suit Helmet!",
		"world.msg.busy=Close chat or current menu first to open Space Navigation Remote.",
		"world.msg.friend_tp=Teleported to %1!",
		"world.sign.footer=--- Earth ---",
		"world.map.title=World Map of Earth",
		"world.map.body=Your GPS: %1 | Nearest cities (tap to fly):",
		"world.map.not_earth=You are currently on %1. Tap below to view Earth cities:",
		"world.map.all_regions=Open All World Regions",
		"world.map.hud=MAP %1 | Near: %2 (%3)",
		"world.dir.N=N",
		"world.dir.NE=NE",
		"world.dir.E=E",
		"world.dir.SE=SE",
		"world.dir.S=S",
		"world.dir.SW=SW",
		"world.dir.W=W",
		"world.dir.NW=NW",
	]

	const ruLines = [
		"entity.world:rocket.name=Космическая ракета",
		"entity.world:planet_earth.name=Земля",
		"entity.world:planet_moon.name=Луна",
		"entity.world:planet_mars.name=Марс",
		"entity.world:planet_venus.name=Венера",
		"entity.world:planet_jupiter.name=Юпитер",
		"entity.world:lunar_walker.name=Лунный страж",
		"entity.world:mars_stalker.name=Марсианский охотник",
		"entity.world:venus_wisp.name=Венерианский дух",
		"action.interact.world_board_rocket=Сесть в ракету",
		"item.world:rocket_placer.name=Космическая ракета",
		"item.world:flight_computer.name=Бортовой компьютер",
		"item.world:space_helmet.name=Космический шлем",
		"item.world:space_remote.name=Пульт навигации",
		"item.world:world_map.name=Карта мира Земли",
		"item.world:titanium_ingot.name=Лунный титановый слиток",
		"item.world:mars_crystal.name=Марсианский кристалл",
		"item.world:sulfur_crystal.name=Венерианский кристалл серы",
		"tile.world:lunar_titanium_ore.name=Лунная титановая руда",
		"tile.world:mars_crimson_ore.name=Марсианская багровая руда",
		"tile.world:venus_sulfur_ore.name=Венерианская серная руда",
		"world.planet.earth=Земля",
		"world.planet.moon=Луна",
		"world.planet.mars=Марс",
		"world.planet.venus=Венера",
		"world.planet.jupiter=Юпитер",
		"world.planet.orbit=Орбита (вид на планеты)",
		"world.ui.title=Пульт навигации",
		"world.ui.btn.planets=Планеты и Космос",
		"world.ui.btn.cities=Города и Достопримечательности",
		"world.ui.btn.friends=Телепорт к другу",
		"world.ui.btn.rocket=Ракета и Набор космонавта",
		"world.ui.btn.coords=Посадка по координатам",
		"world.ui.btn.mode=Сменить режим (Творческий / Выживание)",
		"world.ui.btn.status=Статус исследователя",
		"world.ui.btn.back=< Назад",
		"world.ui.planets.title=Выбор планеты",
		"world.ui.planets.body=Куда отправимся?",
		"world.ui.rocket.title=Запуск ракеты",
		"world.ui.rocket.body=Выбери планету для полёта (друзья рядом полетят вместе с тобой!):",
		"world.ui.regions.title=Города и Достопримечательности",
		"world.ui.regions.body=Выбери регион:",
		"world.ui.region.russia=Россия и соседи",
		"world.ui.region.europe=Европа",
		"world.ui.region.americas=Америка",
		"world.ui.region.asia=Азия, Африка и Океания",
		"world.ui.region.space=Космические базы",
		"world.ui.friends.title=Телепорт к другу",
		"world.ui.friends.body=Выбери игрока онлайн:",
		"world.ui.friends.none=Сейчас рядом нет других игроков онлайн.",
		"world.ui.kit.title=Ракета и Набор космонавта",
		"world.ui.kit.body=Построй стартовую площадку (Железный блок + 4 блока редстоуна крестом и нажми на центр) или выбери действие:",
		"world.ui.kit.deploy=Поставить ракету рядом",
		"world.ui.kit.launch=Запустить ракету",
		"world.ui.kit.grant=Выдать полный набор космонавта",
		"world.ui.coords.title=Посадка по координатам",
		"world.ui.coords.planet=Планета",
		"world.ui.coords.lat=Широта (-90..90)",
		"world.ui.coords.lon=Долгота (-180..180)",
		"world.ui.status.title=Статус исследователя",
		"world.msg.welcome=Добро пожаловать! Нажми Пультом навигации, чтобы летать по городам и планетам!",
		"world.msg.launchpad_built=Стартовая площадка активирована! Ракета собрана — садись и выбирай планету!",
		"world.msg.rocket_deployed=Ракета установлена! Садись в неё и нажми Бортовой компьютер или Пульт.",
		"world.msg.board_first=Сначала сядь в ракету (поставь из инвентаря или построй площадку: Железный блок + 4 блока редстоуна).",
		"world.msg.countdown=Пуск на %1 через %2...",
		"world.msg.liftoff=ПУСК! Летим на %1!",
		"world.msg.discovered_planet=%1 открыл планету: %2!",
		"world.msg.discovered_city=Добро пожаловать в: %1!",
		"world.msg.kit_granted=Выдан набор космонавта: Ракета, Бортовой компьютер, Шлем, Пульт.",
		"world.msg.mode_creative=Режим игры: Творческий.",
		"world.msg.mode_survival=Режим игры: Выживание.",
		"world.msg.no_oxygen=ВНИМАНИЕ: Нет кислорода — надень Космический шлем!",
		"world.msg.busy=Сначала закрой чат или текущее меню, чтобы открыть Пульт.",
		"world.msg.friend_tp=Телепорт к игроку %1!",
		"world.sign.footer=--- Земля ---",
		"world.map.title=Карта мира Земли",
		"world.map.body=Координаты: %1 | Ближайшие города (нажми для перелёта):",
		"world.map.not_earth=Ты сейчас на планете: %1. Нажми ниже, чтобы выбрать город на Земле:",
		"world.map.all_regions=Открыть все регионы Земли",
		"world.map.hud=КАРТА %1 | Рядом: %2 (%3)",
		"world.dir.N=С",
		"world.dir.NE=СВ",
		"world.dir.E=В",
		"world.dir.SE=ЮВ",
		"world.dir.S=Ю",
		"world.dir.SW=ЮЗ",
		"world.dir.W=З",
		"world.dir.NW=СЗ",
	]

	for (const p of allPlaces) {
		enLines.push(`world.place.${p.id}=${p.name}`)
		ruLines.push(`world.place.${p.id}=${p.nameRu ?? p.name}`)
	}

	const textsDir = path.join(RP_DIR, "texts")
	await mkdir(textsDir, { recursive: true })
	await writeFile(path.join(textsDir, "en_US.lang"), `${enLines.join("\n")}\n`)
	await writeFile(path.join(textsDir, "ru_RU.lang"), `${ruLines.join("\n")}\n`)
}

await generateLangFiles()

console.log(`Generated planet, rocket, and 3 mob models in ${MODELS_DIR}`)
console.log(
	`Generated planet/mob/ore textures, item icons, and BP/RP pack_icon.png`,
)
