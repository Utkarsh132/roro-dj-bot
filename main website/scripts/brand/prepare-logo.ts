/**
 * Turn the supplied logo into a mask-ready PNG.
 *
 * The source is a JPEG: gold script lettering on a white background. JPEG has
 * no alpha channel, so using it directly as a CSS mask would produce a solid
 * coloured rectangle — the mask reads alpha, and every pixel of a JPEG is fully
 * opaque. The white has to become genuine transparency first.
 *
 * A plain brightness threshold is the obvious approach and the wrong one: the
 * lettering's own specular highlights are almost pure white, so thresholding
 * punches holes straight through the middle of each stroke. Instead alpha is
 * derived from two signals, taking whichever is stronger:
 *
 *   - **saturation** — gold is strongly saturated, white and grey are not. This
 *     is what catches the body of the lettering, highlights included, because a
 *     bright gold highlight is still far more saturated than paper.
 *   - **darkness** — the outlines and shadows are dark and unsaturated, so
 *     saturation alone would drop them. Distance below white recovers them.
 *
 * Run: npx tsx scripts/brand/prepare-logo.ts [source] [destination]
 */

import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

/** Below this, a pixel is treated as paper regardless of the other signal. */
const NOISE_FLOOR = 26
/** Above this, a pixel is fully opaque; between the two it ramps. */
const SOLID_AT = 78

function alphaFor(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const saturation = max - min
  const darkness = 255 - max

  const signal = Math.max(saturation, darkness)
  if (signal <= NOISE_FLOOR) return 0
  if (signal >= SOLID_AT) return 255
  // A ramp rather than a hard cut, so the edges of the strokes stay smooth
  // instead of turning into stair-stepped pixels.
  return Math.round(((signal - NOISE_FLOOR) / (SOLID_AT - NOISE_FLOOR)) * 255)
}

async function main(): Promise<void> {
  const source = path.resolve(process.cwd(), process.argv[2] ?? 'public/logo.jpeg')
  const destination = path.resolve(process.cwd(), process.argv[3] ?? 'public/brand/roro-logo.png')

  const image = sharp(source).ensureAlpha()
  const { data, info } = await image.raw().toBuffer({ resolveWithObject: true })
  const { width, height, channels } = info

  const out = Buffer.alloc(width * height * 4)
  let opaque = 0

  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const source = pixel * channels
    const target = pixel * 4
    const r = data[source]
    const g = data[source + 1]
    const b = data[source + 2]
    const alpha = alphaFor(r, g, b)

    // The mask only reads alpha — the colour is painted by CSS — but the RGB is
    // kept faithful so the same file can also be used as a normal image.
    out[target] = r
    out[target + 1] = g
    out[target + 2] = b
    out[target + 3] = alpha
    if (alpha > 0) opaque += 1
  }

  await mkdir(path.dirname(destination), { recursive: true })

  const trimmed = await sharp(out, { raw: { width, height, channels: 4 } })
    // Crop the transparent margin so the mark sits flush in its box; without
    // this the logo floats in whatever whitespace the original had.
    .trim({ threshold: 1 })
    // The header renders this around 32px tall, so 720px wide is still roughly
    // 4x for the densest screens. The full-resolution source is nearly a
    // megabyte, which is a lot to spend on a mark most visitors see once.
    .resize(720, null, { fit: 'inside', withoutEnlargement: true })
    // Used as a mask, so only alpha is read. Palette quantisation keeps the
    // alpha ramp that makes the stroke edges smooth while dropping the colour
    // depth nobody looks at.
    .png({ compressionLevel: 9, palette: true, quality: 90 })
    .toBuffer()

  await sharp(trimmed).toFile(destination)
  const meta = await sharp(trimmed).metadata()

  const coverage = ((opaque / (width * height)) * 100).toFixed(1)
  console.log(`  ✓ ${destination}`)
  console.log(`    ${meta.width}×${meta.height}, ${(trimmed.byteLength / 1024).toFixed(0)} KB`)
  console.log(`    ${coverage}% of the source was kept as visible ink`)

  if (opaque === 0) {
    throw new Error('Nothing survived the cut — the thresholds are wrong for this image.')
  }
  if (Number(coverage) > 85) {
    console.warn('    ! Almost nothing was removed. Is the background actually white?')
  }
}

main().catch((error: unknown) => {
  console.error('Failed:', error)
  process.exitCode = 1
})
