/**
 * Cut the hero banner into a reusable plate.
 *
 * The supplied reference has its headline baked into the pixels. Shipping it
 * whole would mean the hero's main message could not be translated, could not
 * reflow on a phone, could not be selected or read aloud, and would blur on a
 * high-density display. So the picture is split from the words: this keeps the
 * right-hand artwork — the ink splatter, the silhouetted producer at the desk,
 * the brush stroke — and the headline is rebuilt as real text beside it.
 *
 * The crop starts at 55%. 44% was tried first and left the tail of the comma
 * after ARTIST and a sliver of the T in TEMPLATE standing at the left edge —
 * close enough to look like a rendering fault rather than a design.
 *
 * Handles both banners: the hero ("Be an artist, not a template") and the lyric
 * card ("Got words? Find the beats"). They are built the same way, so they are
 * built by the same code — a second copy of this with two constants changed is
 * how the two drift apart later.
 *
 * Run: npx tsx scripts/brand/prepare-banner.ts
 */

import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

interface Banner {
  source: string
  out: string
  /** Where the baked headline ends and the artwork begins, as a fraction. */
  cropFrom: number
  /** Only the first banner needs to yield the shared paper texture. */
  texture?: boolean
}

const BANNERS: Banner[] = [
  // 0.55: 0.44 was tried first and left the tail of the comma after ARTIST and
  // a sliver of the T in TEMPLATE at the left edge — close enough to look like
  // a rendering fault rather than a design.
  { source: 'assets/source/hero-banner-source.png', out: 'hero-banner', cropFrom: 0.55, texture: true },
  // The lyric banner's lettering runs further right, and its splatter overlaps
  // the final S, so the cut has to clear both.
  { source: 'assets/source/lyric-card-source.png', out: 'lyric-banner', cropFrom: 0.56 },
]

async function main(): Promise<void> {
  const outDir = path.resolve(process.cwd(), 'public/brand')
  await mkdir(outDir, { recursive: true })

  for (const banner of BANNERS) {
    const source = path.resolve(process.cwd(), banner.source)
    const meta = await sharp(source).metadata()
    const width = meta.width ?? 0
    const height = meta.height ?? 0
    if (!width || !height) throw new Error(`Could not read dimensions of ${banner.source}`)

    const left = Math.round(width * banner.cropFrom)

    // The red is keyed OUT of the plate, not kept in it.
    //
    // Baked red meant the banner could only ever be that one red, while the
    // rest of the site drifts continuously through the palette — the panels
    // were the only thing on the page holding still. With the field made
    // transparent, the panel colour shows through and the artwork rides it, so
    // the banners change with everything else.
    //
    // Only the red field goes. The black silhouette and the white brush stroke
    // are the artwork and must survive, so a pixel is judged on how *red* it is
    // — high red channel with both others low — rather than on brightness,
    // which would take the white stroke with it.
    const cropped = await sharp(source)
      .extract({ left, top: 0, width: width - left, height })
      .resize(1400, null, { fit: 'inside', withoutEnlargement: true })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })

    const { width: aw, height: ah, channels: ac } = cropped.info
    const keyed = Buffer.alloc(aw * ah * 4)

    for (let i = 0; i < aw * ah; i += 1) {
      const src = i * ac
      const dst = i * 4
      const r = cropped.data[src]
      const g = cropped.data[src + 1]
      const b = cropped.data[src + 2]

      // Distance from "red field": how dominant red is over the other two.
      const dominance = r - Math.max(g, b)
      // Fully red field at 70+, fully artwork at 25 and below, ramped between
      // so the silhouette keeps a soft edge instead of stair-stepping.
      const alpha =
        dominance >= 70 ? 0 : dominance <= 25 ? 255 : Math.round((1 - (dominance - 25) / 45) * 255)

      keyed[dst] = r
      keyed[dst + 1] = g
      keyed[dst + 2] = b
      keyed[dst + 3] = alpha
    }

    const art = await sharp(keyed, { raw: { width: aw, height: ah, channels: 4 } })
      .webp({ quality: 84, alphaQuality: 92, effort: 6 })
      .toBuffer()

    await sharp(art).toFile(path.join(outDir, `${banner.out}-art.webp`))
    const artMeta = await sharp(art).metadata()
    console.log(`  ✓ ${banner.out}-art.webp  ${artMeta.width}x${artMeta.height}  ${(art.byteLength / 1024).toFixed(0)} KB`)

    if (!banner.texture) continue

    // The paper texture, tiled behind everything so the flat red is not
    // actually flat. Sampled rather than generated: the grain is coarser and
    // more uneven than fractal noise, and using the real thing means the panels
    // and the plates share exactly one surface.
    //
    // The region is *found*, not chosen by hand. Picking coordinates by eye put
    // a corner of the baked white headline inside the tile, and a tiled tile
    // repeats its mistakes — the result was a grid of pale rectangles across the
    // whole banner.
    const TILE = Math.round(Math.min(width, height) * 0.12)
    let best: { left: number; top: number; score: number } | null = null

    for (let fx = 0.08; fx <= 0.86; fx += 0.06) {
      for (let fy = 0.04; fy <= 0.78; fy += 0.06) {
        const l = Math.round(width * fx)
        const t = Math.round(height * fy)
        if (l + TILE > width || t + TILE > height) continue

        // The crop must be materialised before measuring: sharp's .stats()
        // reads the *input* image and ignores operations queued before it, so
        // chaining .extract().stats() silently returns whole-image statistics —
        // every candidate scored identically and the scan kept the first.
        const crop = await sharp(source).extract({ left: l, top: t, width: TILE, height: TILE }).toBuffer()
        const stats = await sharp(crop).stats()

        // Flat AND red. Variance alone is not enough: the flattest region in
        // the whole image is the black silhouette, which won on the first try.
        const [r, g, bl] = stats.channels.map((channel) => channel.mean)
        if (!(r > 120 && g < 90 && bl < 90)) continue

        const score = stats.channels.reduce((total, channel) => total + channel.stdev, 0)
        if (!best || score < best.score) best = { left: l, top: t, score }
      }
    }
    if (!best) throw new Error('Could not find a flat red region to sample.')

    // Desaturated. The tile is sampled from a red field, and a red grain
    // multiplied over a panel forces every panel red — which is the exact
    // problem keying the plates was meant to solve. As neutral grey it darkens
    // and lightens whatever colour is underneath without tinting it, so the
    // same tile works at every point of the palette's drift.
    const texture = await sharp(source)
      .extract({ left: best.left, top: best.top, width: TILE, height: TILE })
      .resize(420, 420, { fit: 'fill' })
      .greyscale()
      // Pulled toward mid-grey so multiply darkens by a little, not a lot.
      .linear(0.4, 150)
      .webp({ quality: 80, effort: 6 })
      .toBuffer()

    await sharp(texture).toFile(path.join(outDir, 'hero-banner-texture.webp'))
    console.log(`  ✓ hero-banner-texture.webp  sampled at ${best.left},${best.top} (variance ${best.score.toFixed(1)})`)
  }
}

main().catch((error: unknown) => {
  console.error('Failed:', error)
  process.exitCode = 1
})
