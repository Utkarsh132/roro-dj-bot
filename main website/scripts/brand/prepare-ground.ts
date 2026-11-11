/**
 * Build the site background from the hero figure's own backdrop.
 *
 * The page should stand in the room the figure was rendered in, using that
 * actual image rather than a gradient that merely resembles it.
 *
 * The figure has to go first, though. Blurring the source until he smears away
 * does not work: he is much darker than the backdrop, so however far it is
 * pushed he survives as a large dark bruise across the middle of the page.
 *
 * So the backdrop is *reconstructed* instead. The four corners are the only
 * regions guaranteed to be free of him, and the backdrop is a smooth two-axis
 * gradient, so a bilinear interpolation of those corners rebuilds it across the
 * whole frame — including everywhere he was standing. The result is the room
 * with nobody in it, in the source's own colours.
 *
 * The plate that comes out is mathematically smooth, and a perfectly smooth
 * background is the one thing that never looks photographic — so grain is laid
 * over it in CSS (see the body::before rule in globals.css) rather than baked
 * in here, which keeps this output a clean gradient that compresses to a few
 * kilobytes.
 *
 * Run: npx tsx scripts/brand/prepare-ground.ts assets/source/hero-figure-source.png
 */

import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

const CORNER = 110
/** Output width. The plate is a smooth gradient, so it can be small and scaled;
 *  1600px keeps it crisp on a wide display for a handful of kilobytes. */
const OUTPUT_WIDTH = 1600

async function main(): Promise<void> {
  const source = path.resolve(process.cwd(), process.argv[2] ?? '')
  const destination = path.resolve(process.cwd(), process.argv[3] ?? 'public/brand/ground.webp')
  if (!process.argv[2]) throw new Error('Usage: prepare-ground.ts <source> [destination]')

  const { data, info } = await sharp(source).raw().toBuffer({ resolveWithObject: true })
  const { width, height, channels } = info

  function sample(x0: number, y0: number): [number, number, number] {
    let r = 0
    let g = 0
    let b = 0
    let n = 0
    for (let y = y0; y < y0 + CORNER; y += 1) {
      for (let x = x0; x < x0 + CORNER; x += 1) {
        const p = (y * width + x) * channels
        r += data[p]
        g += data[p + 1]
        b += data[p + 2]
        n += 1
      }
    }
    return [r / n, g / n, b / n]
  }

  const tl = sample(0, 0)
  const tr = sample(width - CORNER, 0)
  const bl = sample(0, height - CORNER)
  const br = sample(width - CORNER, height - CORNER)

  const outHeight = Math.round((height / width) * OUTPUT_WIDTH)
  const plate = Buffer.alloc(OUTPUT_WIDTH * outHeight * 3)

  for (let y = 0; y < outHeight; y += 1) {
    const fy = y / (outHeight - 1)
    for (let x = 0; x < OUTPUT_WIDTH; x += 1) {
      const fx = x / (OUTPUT_WIDTH - 1)
      const p = (y * OUTPUT_WIDTH + x) * 3
      for (let c = 0; c < 3; c += 1) {
        plate[p + c] =
          (tl[c] * (1 - fx) + tr[c] * fx) * (1 - fy) + (bl[c] * (1 - fx) + br[c] * fx) * fy
      }
    }
  }

  await mkdir(path.dirname(destination), { recursive: true })

  const buffer = await sharp(plate, { raw: { width: OUTPUT_WIDTH, height: outHeight, channels: 3 } })
    .webp({ quality: 88, effort: 5 })
    .toBuffer()

  await sharp(buffer).toFile(destination)

  const hex = (c: [number, number, number]) =>
    `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`

  console.log(`  ✓ ${destination}`)
  console.log(`    ${OUTPUT_WIDTH}×${outHeight}, ${(buffer.byteLength / 1024).toFixed(0)} KB`)
  console.log(`    corners  TL ${hex(tl)}  TR ${hex(tr)}  BL ${hex(bl)}  BR ${hex(br)}`)
}

main().catch((error: unknown) => {
  console.error('Failed:', error)
  process.exitCode = 1
})
