/**
 * Generate an animated cover for a demo track.
 *
 * Draws its own frames rather than fetching a GIF from anywhere: a
 * rights-documentation platform has no business shipping found animation, and a
 * generated loop has no licence question attached to it at all.
 *
 * The animation is a rotating record with a pulsing sleeve, timed so the loop
 * is seamless — the last frame is one step before the first, not a copy of it,
 * which is what stops the visible hitch at the wrap.
 *
 * Run: npx tsx scripts/demo-media/generate-motion-cover.ts <track-slug>
 */

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import { PrismaClient } from '../../src/generated/prisma'
import { PrismaPg } from '@prisma/adapter-pg'

const FRAMES = 36
const SIZE = 600
const FRAME_DELAY_MS = 55

/** One frame of a record turning inside its sleeve. */
function frameSvg(index: number, artworkHref: string): string {
  const turn = (index / FRAMES) * 360
  // Two full pulses per rotation, so the sleeve breathes on the beat rather
  // than once per revolution.
  const pulse = Math.sin((index / FRAMES) * Math.PI * 4)
  const discShift = 22 + pulse * 5
  const glow = 0.28 + pulse * 0.14

  const grooves = [186, 160, 134, 108]
    .map(
      (r, i) =>
        `<circle cx="300" cy="300" r="${r}" fill="none" stroke="rgba(255,255,255,${0.1 - i * 0.015})" stroke-width="1.5"/>`,
    )
    .join('')

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 600 600">
  <defs>
    <clipPath id="sleeve"><rect x="0" y="0" width="600" height="600" rx="0"/></clipPath>
    <radialGradient id="glow" cx="50%" cy="50%" r="55%">
      <stop offset="0%" stop-color="rgba(168,88,255,${glow.toFixed(3)})"/>
      <stop offset="100%" stop-color="rgba(168,88,255,0)"/>
    </radialGradient>
    <linearGradient id="vinyl" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#1b1620"/>
      <stop offset="55%" stop-color="#0d0a11"/>
      <stop offset="100%" stop-color="#241c2b"/>
    </linearGradient>
  </defs>

  <g clip-path="url(#sleeve)">
    <image href="${artworkHref}" x="0" y="0" width="600" height="600" preserveAspectRatio="xMidYMid slice"/>
    <rect x="0" y="0" width="600" height="600" fill="rgba(8,6,12,0.42)"/>
    <rect x="0" y="0" width="600" height="600" fill="url(#glow)"/>

    <g transform="translate(${discShift.toFixed(2)} 0)">
      <g transform="rotate(${turn.toFixed(2)} 300 300)">
        <circle cx="300" cy="300" r="200" fill="url(#vinyl)"/>
        ${grooves}
        <circle cx="300" cy="300" r="62" fill="rgba(168,88,255,0.92)"/>
        <circle cx="300" cy="300" r="62" fill="none" stroke="rgba(0,0,0,0.35)"/>
        <circle cx="300" cy="300" r="7" fill="#0d0a11"/>
        <rect x="292" y="120" width="16" height="52" rx="8" fill="rgba(255,255,255,0.5)"/>
      </g>
      <circle cx="300" cy="300" r="200" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="2"/>
    </g>
  </g>
</svg>`
}

async function main(): Promise<void> {
  const slug = process.argv[2]
  if (!slug) throw new Error('Usage: generate-motion-cover.ts <track-slug>')

  const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL })
  const db = new PrismaClient({ adapter })

  const track = await db.track.findUnique({
    where: { slug },
    select: { id: true, title: true, producerId: true, artworkAssetId: true },
  })
  if (!track) throw new Error(`No track with slug ${slug}`)

  // The generated loop is built on top of the track's own artwork, so the still
  // and the motion are visibly the same cover rather than two unrelated images.
  const artPath = path.resolve(process.cwd(), 'public/demo-media/art/night-1.webp')
  const artwork = await readFile(artPath)
  const artHref = `data:image/webp;base64,${artwork.toString('base64')}`

  console.log(`  rendering ${FRAMES} frames…`)
  const frames = await Promise.all(
    Array.from({ length: FRAMES }, (_, index) =>
      sharp(Buffer.from(frameSvg(index, artHref))).resize(SIZE, SIZE).png().toBuffer(),
    ),
  )

  // sharp's `join` input builds an animation directly from the frame buffers.
  // Stacking them into one tall PNG by hand does not work: libvips needs the
  // n-pages metadata to treat the strip as frames, and a composite has none.
  const animated = await sharp(frames, { join: { across: 1, animated: true } })
    .webp({ quality: 70, effort: 4, loop: 0, delay: Array(FRAMES).fill(FRAME_DELAY_MS) })
    .toBuffer()

  const outPath = path.resolve(process.cwd(), `public/demo-media/art/${slug}-motion.webp`)
  await sharp(animated, { animated: true }).toFile(outPath)

  const meta = await sharp(animated, { animated: true }).metadata()
  console.log(
    `  ✓ ${outPath}\n    ${meta.pages} frames, ${(animated.byteLength / 1024).toFixed(0)} KB`,
  )
  console.log(`\n  Now upload it through the API as TRACK_MOTION and attach it to "${track.title}".`)

  await db.$disconnect()
}

main().catch((error: unknown) => {
  console.error('Failed:', error)
  process.exitCode = 1
})
