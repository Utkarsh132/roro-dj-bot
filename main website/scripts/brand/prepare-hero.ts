/**
 * Cut the hero figure out of his backdrop.
 *
 * The source is a rendered image of a flying figure on a soft peach-to-blue
 * gradient. To read as though he is coming *out* of the page he has to have no
 * rectangle around him at all — a feathered box always reads as a photo pasted
 * on, however softly its edges are faded.
 *
 * A flat colour key will not work, because the backdrop is a gradient: any
 * single reference colour is wrong almost everywhere.
 *
 * Sampling each row's own left and right edges was tried first and failed: the
 * outstretched fist reaches the left edge and the cape reaches the right, so on
 * those rows the "background" sample is the figure himself. The model went
 * wrong exactly where he was, and a bright band survived straight through the
 * middle of the cut.
 *
 * The four corners are the only regions guaranteed to be clean backdrop, so the
 * gradient is modelled from those and interpolated bilinearly across the frame.
 * That reconstructs a smooth two-axis gradient everywhere, including the rows
 * the figure spans completely.
 *
 * Distance is measured with the green channel weighted most heavily, since that
 * is roughly how the eye weights luminance; a plain RGB euclidean distance
 * treats a blue shift as being as visible as a green one, which it is not.
 */

import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

/** Size of the square sampled at each corner to model the backdrop. */
const CORNER = 90
/** Below this distance a pixel is backdrop; above SOLID_AT it is fully figure. */
const NOISE_FLOOR = 58
const SOLID_AT = 118

function weightedDistance(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number) {
  const dr = (r1 - r2) * 0.9
  const dg = (g1 - g2) * 1.35
  const db = (b1 - b2) * 0.75
  return Math.sqrt(dr * dr + dg * dg + db * db)
}

async function main(): Promise<void> {
  const source = path.resolve(process.cwd(), process.argv[2] ?? '')
  const destination = path.resolve(process.cwd(), process.argv[3] ?? 'public/brand/hero-figure.png')
  if (!process.argv[2]) throw new Error('Usage: prepare-hero.ts <source> [destination]')

  const { data, info } = await sharp(source)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const { width, height, channels } = info

  const out = Buffer.alloc(width * height * 4)
  let kept = 0

  /** Average colour of a square region — one corner of the backdrop. */
  function sample(x0: number, y0: number): [number, number, number] {
    let sr = 0
    let sg = 0
    let sb = 0
    let n = 0
    for (let y = y0; y < y0 + CORNER; y += 1) {
      for (let x = x0; x < x0 + CORNER; x += 1) {
        const p = (y * width + x) * channels
        sr += data[p]
        sg += data[p + 1]
        sb += data[p + 2]
        n += 1
      }
    }
    return [sr / n, sg / n, sb / n]
  }

  const tl = sample(0, 0)
  const tr = sample(width - CORNER, 0)
  const bl = sample(0, height - CORNER)
  const brc = sample(width - CORNER, height - CORNER)

  for (let y = 0; y < height; y += 1) {
    const fy = y / (height - 1)

    for (let x = 0; x < width; x += 1) {
      // Bilinear blend of the four corners: the backdrop's colour at this exact
      // point, reconstructed rather than guessed.
      const fx = x / (width - 1)
      const br = (tl[0] * (1 - fx) + tr[0] * fx) * (1 - fy) + (bl[0] * (1 - fx) + brc[0] * fx) * fy
      const bg = (tl[1] * (1 - fx) + tr[1] * fx) * (1 - fy) + (bl[1] * (1 - fx) + brc[1] * fx) * fy
      const bb = (tl[2] * (1 - fx) + tr[2] * fx) * (1 - fy) + (bl[2] * (1 - fx) + brc[2] * fx) * fy

      const src = (y * width + x) * channels
      const dst = (y * width + x) * 4
      const r = data[src]
      const g = data[src + 1]
      const b = data[src + 2]

      const distance = weightedDistance(r, g, b, br, bg, bb)
      let alpha: number
      if (distance <= NOISE_FLOOR) alpha = 0
      else if (distance >= SOLID_AT) alpha = 255
      // A ramp rather than a hard cut, so the silhouette keeps soft edges
      // instead of turning into stair-stepped pixels.
      else alpha = Math.round(((distance - NOISE_FLOOR) / (SOLID_AT - NOISE_FLOOR)) * 255)

      out[dst] = r
      out[dst + 1] = g
      out[dst + 2] = b
      out[dst + 3] = alpha
      if (alpha > 0) kept += 1
    }
  }

  await mkdir(path.dirname(destination), { recursive: true })

  const image = sharp(out, { raw: { width, height, channels: 4 } })
    .trim({ threshold: 6 })
    // A hero image is decorative; 1100px wide covers a 2x render at the size it
    // is used and keeps the payload far below the 1.8 MB source.
    .resize(1100, null, { fit: 'inside', withoutEnlargement: true })
    .png({ compressionLevel: 9, quality: 88 })

  const buffer = await image.toBuffer()
  await sharp(buffer).toFile(destination)
  const meta = await sharp(buffer).metadata()

  const coverage = ((kept / (width * height)) * 100).toFixed(1)
  console.log(`  ✓ ${destination}`)
  console.log(`    ${meta.width}×${meta.height}, ${(buffer.byteLength / 1024).toFixed(0)} KB`)
  console.log(`    ${coverage}% kept as figure`)

  if (kept === 0) throw new Error('Nothing survived the cut — thresholds are wrong for this image.')
  if (Number(coverage) > 80) console.warn('    ! Very little was removed. Check the backdrop.')
}

main().catch((error: unknown) => {
  console.error('Failed:', error)
  process.exitCode = 1
})
