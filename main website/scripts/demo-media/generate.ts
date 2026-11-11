/**
 * Demo imagery generator.
 *
 * Every image is generated locally and deterministically from a seed. Nothing
 * is downloaded, and no photograph of a real person is used: attaching a real
 * face to a fictional producer profile is an impersonation problem regardless
 * of how the photo is licensed. See data/demo-media-attribution.json.
 *
 * Run: npx tsx scripts/demo-media/generate.ts
 */

import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import { escapeXml, paletteFor, rngFor, type Palette, type Rng } from './palette'

const OUTPUT_ROOT = path.resolve(process.cwd(), 'public/demo-media')
const MANIFEST_PATH = path.resolve(process.cwd(), 'data/demo-media-attribution.json')
const GENERATOR_VERSION = '1.0.0'

// A fixed date: the manifest records when assets were obtained, and a wall
// clock would make every regeneration a diff.
const GENERATED_ON = '2026-08-12'

export interface ManifestEntry {
  id: string
  filename: string
  path: string
  purpose: string
  variant: string
  sourceType: 'generated-local'
  generator: string
  generatorVersion: string
  seed: string
  width?: number
  height?: number
  durationSeconds?: number
  byteSize: number
  sha256: string
  licenceNote: string
  obtainedOn: string
}

const LICENCE_NOTE = 'Generated locally for Roro demo data; no third-party rights.'

// --- SVG building blocks ---------------------------------------------------

/**
 * A standalone grain layer.
 *
 * This is a source filter, not a compositing one: it must be applied to a
 * filled rect so feTurbulence has something to paint. Blending against
 * SourceGraphic on an empty element produces nothing at all, which is the
 * mistake that made the first pass look like flat gradients.
 */
function grainFilter(id: string, opacity: number, seedValue: number): string {
  return `<filter id="${id}" x="0%" y="0%" width="100%" height="100%">
    <feTurbulence type="fractalNoise" baseFrequency="0.75" numOctaves="4" seed="${seedValue}" result="noise"/>
    <feColorMatrix in="noise" type="saturate" values="0"/>
    <feComponentTransfer>
      <feFuncA type="linear" slope="${opacity}" intercept="0"/>
    </feComponentTransfer>
  </filter>`
}

function blurFilter(id: string, deviation: number): string {
  return `<filter id="${id}" x="-30%" y="-30%" width="160%" height="160%">
    <feGaussianBlur stdDeviation="${deviation}"/>
  </filter>`
}

/** Soft overlapping colour blobs — the base layer for most families. */
function gradientMesh(rng: Rng, palette: Palette, size: number, count: number): string {
  const blobs: string[] = []
  for (let i = 0; i < count; i += 1) {
    const colour = rng.pick([...palette.shades, palette.accent])
    const cx = rng.between(-0.1, 1.1) * size
    const cy = rng.between(-0.1, 1.1) * size
    const r = rng.between(0.25, 0.7) * size
    blobs.push(
      `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="${colour}" opacity="${rng
        .between(0.35, 0.8)
        .toFixed(2)}"/>`,
    )
  }
  return `<g filter="url(#soft)">${blobs.join('')}</g>`
}

// --- Cover art families ----------------------------------------------------

type Family = (rng: Rng, palette: Palette, size: number) => string

/** Concentric rings suggesting interference patterns and resonance. */
const rings: Family = (rng, palette, size) => {
  const cx = rng.between(0.3, 0.7) * size
  const cy = rng.between(0.3, 0.7) * size
  const count = rng.int(14, 30)
  const parts: string[] = []
  for (let i = count; i > 0; i -= 1) {
    const r = (i / count) * size * rng.between(0.55, 0.8)
    parts.push(
      `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="none" stroke="${
        i % 3 === 0 ? palette.accent : rng.pick(palette.shades)
      }" stroke-width="${rng.between(1, size * 0.012).toFixed(2)}" opacity="${rng.between(0.25, 0.9).toFixed(2)}"/>`,
    )
  }
  return parts.join('')
}

/** Vertical bars derived from a pseudo-spectrum — a nod to a mixer channel. */
const spectrum: Family = (rng, palette, size) => {
  const bars = rng.int(24, 64)
  const width = size / bars
  const parts: string[] = []
  for (let i = 0; i < bars; i += 1) {
    // Smooth envelope so it reads as a spectrum, not random noise.
    const envelope = Math.sin((i / bars) * Math.PI) ** rng.between(0.6, 1.8)
    const height = envelope * size * rng.between(0.45, 0.95)
    parts.push(
      `<rect x="${(i * width).toFixed(2)}" y="${(size - height).toFixed(2)}" width="${(width * 0.82).toFixed(
        2,
      )}" height="${height.toFixed(2)}" fill="${
        i % 7 === 0 ? palette.highlight : rng.pick(palette.shades)
      }" opacity="${rng.between(0.5, 0.95).toFixed(2)}"/>`,
    )
  }
  return parts.join('')
}

/** Rotated geometric planes — architectural, print-poster feeling. */
const planes: Family = (rng, palette, size) => {
  const parts: string[] = []
  for (let i = 0; i < rng.int(3, 7); i += 1) {
    const w = rng.between(0.3, 1.1) * size
    const h = rng.between(0.08, 0.4) * size
    const x = rng.between(-0.2, 0.8) * size
    const y = rng.between(-0.1, 0.9) * size
    const angle = rng.between(-40, 40)
    parts.push(
      `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(
        1,
      )}" fill="${rng.pick([...palette.shades, palette.accent])}" opacity="${rng
        .between(0.5, 0.95)
        .toFixed(2)}" transform="rotate(${angle.toFixed(1)} ${(x + w / 2).toFixed(1)} ${(y + h / 2).toFixed(1)})"/>`,
    )
  }
  return parts.join('')
}

/** A waveform envelope rendered as a solid form. */
const waveform: Family = (rng, palette, size) => {
  const points = 80
  const mid = size * rng.between(0.4, 0.6)
  const amp = size * rng.between(0.12, 0.3)
  const freq = rng.between(1.5, 5)
  const top: string[] = []
  const bottom: string[] = []
  for (let i = 0; i <= points; i += 1) {
    const t = i / points
    const x = t * size
    const envelope = Math.sin(t * Math.PI) ** 0.7
    const y = Math.sin(t * Math.PI * 2 * freq + rng.next() * 0.05) * amp * envelope
    top.push(`${x.toFixed(1)},${(mid + y).toFixed(1)}`)
    bottom.unshift(`${x.toFixed(1)},${(mid - y).toFixed(1)}`)
  }
  return `<polygon points="${top.join(' ')} ${bottom.join(' ')}" fill="${palette.accent}" opacity="0.85"/>`
}

/** Dense stipple field — grainy, textural, quiet. */
const field: Family = (rng, palette, size) => {
  const parts: string[] = []
  for (let i = 0; i < 260; i += 1) {
    parts.push(
      `<circle cx="${(rng.next() * size).toFixed(1)}" cy="${(rng.next() * size).toFixed(1)}" r="${rng
        .between(size * 0.002, size * 0.02)
        .toFixed(2)}" fill="${rng.pick([...palette.shades, palette.highlight])}" opacity="${rng
        .between(0.15, 0.75)
        .toFixed(2)}"/>`,
    )
  }
  return parts.join('')
}


/**
 * Silk — long flowing bands with a soft sheen.
 *
 * Sensual by suggestion only: these are draped curves and highlights, never
 * figurative. The read is fabric and skin-adjacent warmth, which is the register
 * a club flyer works in without depicting anybody.
 */
const silk: Family = (rng, palette, size) => {
  const parts: string[] = []
  const bands = rng.int(4, 7)

  for (let i = 0; i < bands; i += 1) {
    const y = (i / bands) * size + rng.between(-size * 0.06, size * 0.06)
    const amp = rng.between(size * 0.06, size * 0.16)
    const freq = rng.between(1.2, 2.6)
    const thickness = rng.between(size * 0.06, size * 0.18)

    const top: string[] = []
    const bottom: string[] = []
    for (let step = 0; step <= 40; step += 1) {
      const t = step / 40
      const x = t * size
      const wobble = Math.sin(t * Math.PI * freq + i) * amp
      top.push(`${x.toFixed(1)},${(y + wobble).toFixed(1)}`)
      bottom.unshift(`${x.toFixed(1)},${(y + wobble + thickness).toFixed(1)}`)
    }

    parts.push(
      `<polygon points="${top.join(' ')} ${bottom.join(' ')}" fill="${rng.pick([
        ...palette.shades,
        palette.accent,
      ])}" opacity="${rng.between(0.45, 0.9).toFixed(2)}"/>`,
    )
    // A highlight running along the crest is what makes it read as satin.
    parts.push(
      `<polyline points="${top.join(' ')}" fill="none" stroke="${palette.highlight}" stroke-width="${(
        size * 0.004
      ).toFixed(2)}" opacity="${rng.between(0.25, 0.6).toFixed(2)}"/>`,
    )
  }
  return parts.join('')
}

/** Heat — thermal blooms, like a body-heat camera pointed at a dancefloor. */
const heat: Family = (rng, palette, size) => {
  const parts: string[] = []
  const blooms = rng.int(2, 4)

  for (let i = 0; i < blooms; i += 1) {
    const cx = rng.between(0.15, 0.85) * size
    const cy = rng.between(0.15, 0.85) * size
    const rings = rng.int(6, 12)
    for (let r = rings; r > 0; r -= 1) {
      const radius = (r / rings) * rng.between(size * 0.18, size * 0.4)
      const shade =
        r > rings * 0.7 ? palette.shades[1] : r > rings * 0.4 ? palette.accent : palette.highlight
      parts.push(
        `<ellipse cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" rx="${radius.toFixed(1)}" ry="${(
          radius * rng.between(0.6, 1.0)
        ).toFixed(1)}" fill="${shade}" opacity="${(0.1 + (1 - r / rings) * 0.35).toFixed(2)}"/>`,
      )
    }
  }
  return parts.join('')
}

/** Chrome — liquid metal ribbons. Latex sheen, hard specular edges. */
const chrome: Family = (rng, palette, size) => {
  const parts: string[] = []
  for (let i = 0; i < rng.int(3, 6); i += 1) {
    const cx = rng.between(0.2, 0.8) * size
    const cy = rng.between(0.2, 0.8) * size
    const rx = rng.between(size * 0.12, size * 0.36)
    const ry = rng.between(size * 0.04, size * 0.16)
    const angle = rng.between(0, 180)
    parts.push(
      `<ellipse cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" rx="${rx.toFixed(1)}" ry="${ry.toFixed(
        1,
      )}" fill="${rng.pick(palette.shades)}" opacity="0.75" transform="rotate(${angle.toFixed(
        1,
      )} ${cx.toFixed(1)} ${cy.toFixed(1)})"/>`,
    )
    parts.push(
      `<ellipse cx="${cx.toFixed(1)}" cy="${(cy - ry * 0.35).toFixed(1)}" rx="${(rx * 0.8).toFixed(
        1,
      )}" ry="${(ry * 0.22).toFixed(1)}" fill="${palette.highlight}" opacity="${rng
        .between(0.35, 0.8)
        .toFixed(2)}" transform="rotate(${angle.toFixed(1)} ${cx.toFixed(1)} ${cy.toFixed(1)})"/>`,
    )
  }
  return parts.join('')
}

const COVER_FAMILIES: readonly Family[] = [
  rings, spectrum, planes, waveform, field, silk, heat, chrome,
]

// --- Composers -------------------------------------------------------------

function coverSvg(seed: string, size: number): string {
  const rng = rngFor(seed)
  const palette = paletteFor(seed)
  const family = COVER_FAMILIES[Math.floor(rng.next() * COVER_FAMILIES.length)]
  const angle = rng.int(0, 360)

  // Order matters: ground, a dimmed colour bed, then the family art at full
  // strength on top. Overlaying a heavy wash on the artwork is what flattened
  // the first pass into mud.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <defs>
      ${blurFilter('soft', size * 0.07)}
      ${grainFilter('grain', 0.09, rng.int(1, 9999))}
      <linearGradient id="wash" gradientTransform="rotate(${angle})">
        <stop offset="0%" stop-color="${palette.shades[2]}" stop-opacity="0.55"/>
        <stop offset="100%" stop-color="${palette.ground}" stop-opacity="0"/>
      </linearGradient>
      <radialGradient id="vignette">
        <stop offset="55%" stop-color="${palette.ground}" stop-opacity="0"/>
        <stop offset="100%" stop-color="${palette.ground}" stop-opacity="0.75"/>
      </radialGradient>
    </defs>
    <rect width="${size}" height="${size}" fill="${palette.ground}"/>
    <g opacity="0.7">${gradientMesh(rng, palette, size, rng.int(3, 5))}</g>
    <rect width="${size}" height="${size}" fill="url(#wash)"/>
    <g>${family(rng, palette, size)}</g>
    <rect width="${size}" height="${size}" fill="url(#vignette)"/>
    <rect width="${size}" height="${size}" filter="url(#grain)" opacity="0.5"/>
  </svg>`
}

function avatarSvg(seed: string, size: number, initials: string): string {
  const rng = rngFor(`avatar:${seed}`)
  const palette = paletteFor(`avatar:${seed}`)

  // Identicon-ish symmetry: a mirrored cell grid reads as a deliberate mark
  // rather than noise, and stays legible at 32px in a comment thread.
  const cells = 5
  const cell = size / cells
  const squares: string[] = []
  for (let y = 0; y < cells; y += 1) {
    for (let x = 0; x < Math.ceil(cells / 2); x += 1) {
      if (!rng.bool(0.55)) continue
      const colour = rng.pick([...palette.shades.slice(1), palette.accent, palette.highlight])
      const opacity = rng.between(0.55, 1).toFixed(2)
      const mirror = cells - 1 - x
      squares.push(
        `<rect x="${(x * cell).toFixed(1)}" y="${(y * cell).toFixed(1)}" width="${cell.toFixed(1)}" height="${cell.toFixed(1)}" fill="${colour}" opacity="${opacity}"/>`,
      )
      if (mirror !== x) {
        squares.push(
          `<rect x="${(mirror * cell).toFixed(1)}" y="${(y * cell).toFixed(1)}" width="${cell.toFixed(1)}" height="${cell.toFixed(1)}" fill="${colour}" opacity="${opacity}"/>`,
        )
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <defs>
      ${blurFilter('soft', size * 0.12)}
      ${grainFilter('grain', 0.12, rng.int(1, 9999))}
    </defs>
    <rect width="${size}" height="${size}" fill="${palette.ground}"/>
    ${gradientMesh(rng, palette, size, 3)}
    <g opacity="0.55" filter="url(#soft)">${squares.join('')}</g>
    <text x="50%" y="50%" text-anchor="middle" dominant-baseline="central"
      font-family="Helvetica, Arial, sans-serif" font-size="${(size * 0.34).toFixed(0)}"
      font-weight="600" fill="${palette.highlight}" opacity="0.95"
      letter-spacing="${(size * 0.01).toFixed(1)}">${escapeXml(initials)}</text>
    <rect width="${size}" height="${size}" filter="url(#grain)" opacity="0.45"/>
  </svg>`
}

function bannerSvg(seed: string, width: number, height: number): string {
  const rng = rngFor(`banner:${seed}`)
  const palette = paletteFor(`banner:${seed}`)

  // Horizontal light streaks suggest depth and falloff across a studio space
  // without depicting one.
  const streaks: string[] = []
  for (let i = 0; i < rng.int(5, 11); i += 1) {
    const y = rng.next() * height
    const h = rng.between(height * 0.02, height * 0.18)
    streaks.push(
      `<rect x="0" y="${y.toFixed(1)}" width="${width}" height="${h.toFixed(1)}" fill="${rng.pick([
        ...palette.shades,
        palette.accent,
      ])}" opacity="${rng.between(0.12, 0.4).toFixed(2)}"/>`,
    )
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <defs>
      ${blurFilter('soft', height * 0.25)}
      ${grainFilter('grain', 0.14, rng.int(1, 9999))}
      <linearGradient id="fade" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="${palette.ground}" stop-opacity="0.1"/>
        <stop offset="100%" stop-color="${palette.ground}" stop-opacity="0.85"/>
      </linearGradient>
    </defs>
    <rect width="${width}" height="${height}" fill="${palette.ground}"/>
    <g filter="url(#soft)">${gradientMesh(rng, palette, Math.max(width, height), 5)}</g>
    <g filter="url(#soft)">${streaks.join('')}</g>
    <rect width="${width}" height="${height}" fill="url(#fade)"/>
    <rect width="${width}" height="${height}" filter="url(#grain)" opacity="0.45"/>
  </svg>`
}

// --- Emitting --------------------------------------------------------------

const manifest: ManifestEntry[] = []

async function emit(
  svg: string,
  options: {
    dir: string
    filename: string
    purpose: string
    variant: string
    seed: string
    width: number
    height: number
  },
): Promise<void> {
  const directory = path.join(OUTPUT_ROOT, options.dir)
  await mkdir(directory, { recursive: true })

  const buffer = await sharp(Buffer.from(svg))
    .resize(options.width, options.height, { fit: 'cover' })
    // Effort is pinned so output bytes are reproducible across runs.
    .webp({ quality: 82, effort: 4 })
    .toBuffer()

  const filePath = path.join(directory, options.filename)
  await writeFile(filePath, buffer)

  manifest.push({
    id: `${options.purpose}:${options.filename}`,
    filename: options.filename,
    path: path.relative(process.cwd(), filePath),
    purpose: options.purpose,
    variant: options.variant,
    sourceType: 'generated-local',
    generator: 'scripts/demo-media/generate.ts',
    generatorVersion: GENERATOR_VERSION,
    seed: options.seed,
    width: options.width,
    height: options.height,
    byteSize: buffer.byteLength,
    sha256: createHash('sha256').update(buffer).digest('hex'),
    licenceNote: LICENCE_NOTE,
    obtainedOn: GENERATED_ON,
  })
}

function initialsFor(name: string): string {
  const parts = name.split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '??'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
}

export interface GenerateOptions {
  avatars: { slug: string; name: string }[]
  covers: { slug: string }[]
  banners: { slug: string }[]
  serviceImages: { slug: string }[]
}

export async function generateImages(options: GenerateOptions): Promise<ManifestEntry[]> {
  manifest.length = 0

  for (const person of options.avatars) {
    const initials = initialsFor(person.name)
    await emit(avatarSvg(person.slug, 512, initials), {
      dir: 'avatars',
      filename: `${person.slug}.webp`,
      purpose: 'AVATAR',
      variant: 'primary',
      seed: person.slug,
      width: 512,
      height: 512,
    })
    await emit(avatarSvg(person.slug, 512, initials), {
      dir: 'avatars',
      filename: `${person.slug}-thumb.webp`,
      purpose: 'AVATAR',
      variant: 'thumb',
      seed: person.slug,
      width: 128,
      height: 128,
    })
  }

  for (const track of options.covers) {
    await emit(coverSvg(track.slug, 1000), {
      dir: 'artwork',
      filename: `${track.slug}.webp`,
      purpose: 'TRACK_ARTWORK',
      variant: 'primary',
      seed: track.slug,
      width: 1000,
      height: 1000,
    })
    await emit(coverSvg(track.slug, 1000), {
      dir: 'artwork',
      filename: `${track.slug}-thumb.webp`,
      purpose: 'TRACK_ARTWORK',
      variant: 'thumb',
      seed: track.slug,
      width: 300,
      height: 300,
    })
  }

  for (const banner of options.banners) {
    await emit(bannerSvg(banner.slug, 1600, 400), {
      dir: 'banners',
      filename: `${banner.slug}.webp`,
      purpose: 'COVER_IMAGE',
      variant: 'primary',
      seed: banner.slug,
      width: 1600,
      height: 400,
    })
  }

  for (const service of options.serviceImages) {
    await emit(bannerSvg(`service:${service.slug}`, 1200, 800), {
      dir: 'services',
      filename: `${service.slug}.webp`,
      purpose: 'SERVICE_IMAGE',
      variant: 'primary',
      seed: `service:${service.slug}`,
      width: 1200,
      height: 800,
    })
  }

  return [...manifest]
}

export async function writeManifest(entries: ManifestEntry[]): Promise<void> {
  await mkdir(path.dirname(MANIFEST_PATH), { recursive: true })
  const payload = {
    note:
      'All demo media in this manifest is generated locally and deterministically. ' +
      'No photographs of real people are used: attaching a real face to a fictional ' +
      'producer profile would be an impersonation problem regardless of the photo licence. ' +
      'If real stock imagery is ever introduced, each asset must record sourceUrl, ' +
      'sourceAuthor and the licence in these same fields.',
    generator: 'scripts/demo-media/generate.ts',
    generatorVersion: GENERATOR_VERSION,
    generatedOn: GENERATED_ON,
    assetCount: entries.length,
    assets: entries,
  }
  await writeFile(MANIFEST_PATH, `${JSON.stringify(payload, null, 2)}\n`)
}
