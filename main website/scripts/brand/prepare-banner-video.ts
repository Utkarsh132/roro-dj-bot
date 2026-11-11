/**
 * Cut the two supplied clips into web-deliverable banner plates.
 *
 * The still plates (prepare-banner.ts) key the red field out so the panel
 * colour drifts through them. Video cannot do that — there is no alpha channel
 * to key into at any codec we can ship — so these ride *over* the panel instead
 * of inside it, and the feathered mask on `.banner-art` is what joins them to
 * the flat ink. The still plate stays in the tree and stays the poster: it is
 * what paints before the first frame arrives, and what is shown outright when
 * the visitor has asked for reduced motion.
 *
 * Two things about the sources make this script necessary rather than a copy:
 *
 *   1. The lyric source is **HEVC**. Safari plays it; Chrome and Firefox do
 *      not, on any desktop platform. Dropping the original into `public/` would
 *      have looked correct on the Mac it was tested on and shown a black
 *      rectangle to most of the audience.
 *   2. Both sources carry an AAC track. A banner autoplays, and a banner that
 *      autoplays with audio is both obnoxious and blocked — every browser
 *      refuses to autoplay an unmuted video, so the audio track's only effect
 *      would be to make the video not play at all. `-an` removes it.
 *
 * 1280 wide, not 1920: the plate is at most ~46rem of a 62% column and is
 * feathered to nothing across its left quarter, so the extra pixels cost about
 * 2.5x the bytes and buy nothing visible. Dark, soft-focus footage is also
 * exactly the content CRF handles best.
 *
 * WebM is emitted second and is *larger* than the MP4 here — VP9 does badly on
 * grainy low-light footage. It stays because a `<source>` list is tried in
 * order and only the first supported entry is fetched: H.264 serves everyone
 * who can play it, and the WebM exists for Firefox builds on Linux that ship
 * without the H.264 decoder. Nobody downloads both.
 *
 * Run: npx tsx scripts/brand/prepare-banner-video.ts
 */

import { execFile } from 'node:child_process'
import { mkdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import sharp from 'sharp'

const run = promisify(execFile)

interface BannerVideo {
  /** Source clip, under the gitignored assets/source. */
  source: string
  /** Basename shared by every artefact this produces, under public/brand. */
  out: string
}

const BANNERS: BannerVideo[] = [
  // The concert clip, run full-bleed behind the hero copy. Its subject stands
  // right of centre against an almost black left half, which is why the
  // headline can sit straight on top of it: the footage was already leaving
  // that half empty.
  //
  // Only one entry. The lyric panel was given a loop too and then taken back
  // off it — the supplied sting's subtitle read "MISUICC" in every frame, and
  // it rendered large and legible next to the real wordmark. That panel is back
  // on its still plate. To restore it, drop a corrected clip at
  // assets/source/lyric-banner-source.mp4, add it here, and point
  // `.banner-art--lyric` at the poster again.
  { source: 'assets/source/hero-banner-source.mp4', out: 'hero-banner' },
]

/** Scale to a fixed width, keeping the height even — yuv420p requires it. */
const SCALE = 'scale=1280:-2:flags=lanczos'

async function main(): Promise<void> {
  const outDir = path.resolve(process.cwd(), 'public/brand')
  await mkdir(outDir, { recursive: true })

  for (const banner of BANNERS) {
    const source = path.resolve(process.cwd(), banner.source)

    // +faststart moves the moov atom to the front. Without it the player has to
    // read to the end of the file before it can show frame one, which on a
    // banner means the poster sits there for the whole download.
    await run('ffmpeg', [
      '-v', 'error', '-y', '-i', source,
      '-an',
      '-vf', SCALE,
      '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
      '-crf', '28', '-preset', 'slow',
      '-movflags', '+faststart',
      path.join(outDir, `${banner.out}.mp4`),
    ])

    await run('ffmpeg', [
      '-v', 'error', '-y', '-i', source,
      '-an',
      '-vf', SCALE,
      '-c:v', 'libvpx-vp9', '-crf', '36', '-b:v', '0',
      '-row-mt', '1', '-deadline', 'good', '-cpu-used', '2',
      path.join(outDir, `${banner.out}.webm`),
    ])

    // The poster is frame zero, not a hand-picked prettier frame. Playback
    // starts at frame zero, so any other choice puts a visible jump at the
    // moment the video takes over from the still.
    const frame = path.join(outDir, `${banner.out}-poster.png`)
    await run('ffmpeg', [
      '-v', 'error', '-y', '-ss', '0', '-i', source,
      '-frames:v', '1', '-vf', SCALE,
      frame,
    ])
    await sharp(frame).webp({ quality: 78, effort: 6 }).toFile(path.join(outDir, `${banner.out}-poster.webp`))
    await run('rm', ['-f', frame])

    for (const ext of ['mp4', 'webm', '-poster.webp']) {
      const file = path.join(outDir, `${banner.out}${ext.startsWith('-') ? ext : `.${ext}`}`)
      const { size } = await stat(file)
      console.log(`  ✓ ${path.basename(file).padEnd(26)} ${(size / 1024).toFixed(0)} KB`)
    }
  }
}

main().catch((error: unknown) => {
  console.error('Failed:', error)
  process.exitCode = 1
})
