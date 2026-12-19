import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { deflateSync } from "node:zlib"

const ROOT = process.cwd()
const BP_DIR = path.join(ROOT, "addon", "packs", "BP")
const RP_DIR = path.join(ROOT, "addon", "packs", "RP")
const MODEL_PATH = path.join(
	RP_DIR,
	"models",
	"entity",
	"planet_sphere.geo.json",
)
const TEXTURES_DIR = path.join(RP_DIR, "textures", "entity")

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

function generateEarthTexture(): Buffer {
	const rgba = new Uint8Array(TEX_WIDTH * TEX_HEIGHT * 4)

	for (let y = 0; y < TEX_HEIGHT; y += 1) {
		const lat = 90 - ((y + 0.5) / TEX_HEIGHT) * 180
		for (let x = 0; x < TEX_WIDTH; x += 1) {
			const lon = ((x + 0.5) / TEX_WIDTH) * 360 - 180
			const idx = (y * TEX_WIDTH + x) * 4
			const [r, g, b] = sampleEarthRgb(lat, lon)
			rgba[idx] = r
			rgba[idx + 1] = g
			rgba[idx + 2] = b
			rgba[idx + 3] = 255
		}
	}

	return encodeRgbaPng(TEX_WIDTH, TEX_HEIGHT, rgba)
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

await mkdir(path.dirname(MODEL_PATH), { recursive: true })
await mkdir(TEXTURES_DIR, { recursive: true })

await writeFile(MODEL_PATH, `${JSON.stringify(generateSphereGeo())}\n`)
await writeFile(
	path.join(TEXTURES_DIR, "planet_earth.png"),
	generateEarthTexture(),
)
await writeFile(
	path.join(TEXTURES_DIR, "planet_moon.png"),
	generateMoonTexture(),
)

const iconPng = generatePackIcon()
await writeFile(path.join(BP_DIR, "pack_icon.png"), iconPng)
await writeFile(path.join(RP_DIR, "pack_icon.png"), iconPng)

console.log(`Generated ${MODEL_PATH}`)
console.log(`Generated Earth/Moon textures and BP/RP pack_icon.png`)
