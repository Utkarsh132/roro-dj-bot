import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { AppError, badRequest } from './errors'
import { getEnv } from './env'

/**
 * Animated cover art.
 *
 * A producer can attach a short loop to a track. The still artwork is what
 * loads; the loop plays only while someone hovers or focuses the card. This
 * module turns whatever they upload into something safe and small enough to
 * autoplay in a grid of twenty cards.
 *
 * Two input families, one output each:
 *
 *   - animated GIF or animated WebP  → animated WebP
 *   - MP4 or WebM                    → silent MP4 (H.264) + a WebP poster
 *
 * GIF is re-encoded rather than passed through because an animated GIF of any
 * useful size is enormous — a few hundred kilobytes at best, several megabytes
 * routinely — and a marketplace grid may hold twenty of them.
 *
 * Audio is stripped from video, unconditionally. The global player is the only
 * thing on this site allowed to make noise, and a cover loop that started
 * playing sound on hover would fight it.
 */

/** Mirrors the private helper in lib/images.ts rather than widening that
 *  module's exports for one call site. */
function unsupported(message: string, logDetail?: unknown): AppError {
  return new AppError('UNSUPPORTED_MEDIA_TYPE', message, { logDetail })
}

const MAX_DURATION_SECONDS = 8
const MAX_DIMENSION = 720
const MAX_FRAMES = 300

export type MotionKind = 'animated-image' | 'video'

export interface MotionResult {
  kind: MotionKind
  /** The loop itself. */
  primary: { body: Buffer; mimeType: string; extension: string }
  /** First frame, used as the still while the loop loads. */
  poster: { body: Buffer; mimeType: string; extension: string }
  width: number
  height: number
  durationSeconds: number | null
}

/**
 * Magic-byte sniffing, deliberately mirroring lib/images.ts.
 *
 * The container is never taken from the client's Content-Type or the filename.
 * Both are attacker-controlled, and a file that claims one type while being
 * another is the whole basis of polyglot smuggling.
 */
export function sniffMotionFormat(buffer: Buffer): 'gif' | 'webp' | 'mp4' | 'webm' | null {
  if (buffer.length < 16) return null

  if (buffer.subarray(0, 3).toString('latin1') === 'GIF') return 'gif'
  if (
    buffer.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buffer.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'webp'
  }
  // EBML header — Matroska and WebM share it.
  if (buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return 'webm'
  // ISO base media: a 4-byte size then 'ftyp'. The brand is not restricted here
  // because ffmpeg is the actual decoder and will reject what it cannot read.
  if (buffer.subarray(4, 8).toString('latin1') === 'ftyp') return 'mp4'

  return null
}

export async function processMotion(buffer: Buffer, maxBytes: number): Promise<MotionResult> {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) {
    throw badRequest('No file was uploaded.')
  }
  if (buffer.byteLength > maxBytes) {
    throw badRequest('That file is too large.', { byteSize: buffer.byteLength, maxBytes })
  }

  const format = sniffMotionFormat(buffer)
  if (format === null) {
    throw unsupported(
      'Animated covers must be a GIF, an animated WebP, an MP4 or a WebM file.',
    )
  }

  return format === 'gif' || format === 'webp'
    ? processAnimatedImage(buffer, format)
    : processVideo(buffer)
}

async function processAnimatedImage(buffer: Buffer, sniffed: 'gif' | 'webp'): Promise<MotionResult> {
  let probe
  try {
    // `animated: true` is the difference from the still-image pipeline, which
    // reads only the first frame. `pages` tells us whether there is in fact
    // more than one.
    probe = await sharp(buffer, { animated: true }).metadata()
  } catch (error) {
    throw unsupported('That file could not be read as an animation.', error)
  }

  // The decoder and the magic bytes must agree — a disagreement means the file
  // is valid as two formats at once, which is smuggling rather than an upload.
  if (probe.format !== sniffed) {
    throw unsupported('That file format is not supported.', {
      sniffed,
      decoded: probe.format,
    })
  }

  const frames = probe.pages ?? 1
  if (frames < 2) {
    throw badRequest(
      'That image has only one frame. Upload an animated GIF or WebP, or use the still artwork field instead.',
    )
  }
  if (frames > MAX_FRAMES) {
    throw badRequest(`That animation has ${frames} frames; the limit is ${MAX_FRAMES}.`)
  }

  // `pageHeight` is the height of a single frame; `height` is every frame
  // stacked, so using it would scale the loop into a sliver.
  const frameHeight = probe.pageHeight ?? probe.height ?? 0
  const width = probe.width ?? 0
  if (width < 16 || frameHeight < 16) throw badRequest('That animation is too small to use.')

  const primary = await sharp(buffer, { animated: true })
    .resize(MAX_DIMENSION, MAX_DIMENSION, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 72, effort: 4, loop: 0 })
    .toBuffer()

  // Poster comes from the first frame only, so it is a still by construction.
  const poster = await sharp(buffer, { animated: false })
    .resize(MAX_DIMENSION, MAX_DIMENSION, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 80, effort: 4 })
    .toBuffer()

  const meta = await sharp(primary, { animated: true }).metadata()

  return {
    kind: 'animated-image',
    primary: { body: primary, mimeType: 'image/webp', extension: 'webp' },
    poster: { body: poster, mimeType: 'image/webp', extension: 'webp' },
    width: meta.width ?? width,
    height: meta.pageHeight ?? frameHeight,
    durationSeconds: null,
  }
}

async function processVideo(buffer: Buffer): Promise<MotionResult> {
  const { media } = getEnv()
  const dir = await mkdtemp(path.join(tmpdir(), 'roro-motion-'))
  const input = path.join(dir, 'in')
  const output = path.join(dir, 'out.mp4')
  const posterPath = path.join(dir, 'poster.webp')

  try {
    await writeFile(input, buffer)

    const probed = await probeVideo(media.ffprobePath, input)
    if (probed.width < 16 || probed.height < 16) {
      throw badRequest('That video is too small to use.')
    }

    await run(media.ffmpegPath, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      input,
      // Trim rather than reject: a producer who uploads a whole music video gets
      // the opening as a loop instead of an error.
      '-t',
      String(MAX_DURATION_SECONDS),
      // Silent, unconditionally — see the module comment.
      '-an',
      // Even dimensions are required by H.264 chroma subsampling; the scale
      // filter rounds rather than failing on an odd-sized source.
      '-vf',
      `scale='min(${MAX_DIMENSION},iw)':-2:flags=lanczos`,
      '-c:v',
      'libx264',
      '-profile:v',
      'baseline',
      '-pix_fmt',
      'yuv420p',
      '-crf',
      '30',
      '-preset',
      'veryfast',
      // Puts the index at the front so playback can start before the whole file
      // has arrived — the difference between an instant hover and a stall.
      '-movflags',
      '+faststart',
      '-y',
      output,
    ])

    await run(media.ffmpegPath, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      input,
      '-frames:v',
      '1',
      '-vf',
      `scale='min(${MAX_DIMENSION},iw)':-2:flags=lanczos`,
      '-y',
      posterPath,
    ])

    const [primaryBody, posterBody] = await Promise.all([readFile(output), readFile(posterPath)])
    if (primaryBody.byteLength === 0) {
      throw unsupported('That video could not be converted.')
    }

    return {
      kind: 'video',
      primary: { body: primaryBody, mimeType: 'video/mp4', extension: 'mp4' },
      poster: { body: posterBody, mimeType: 'image/webp', extension: 'webp' },
      width: probed.width,
      height: probed.height,
      durationSeconds: Math.min(probed.duration, MAX_DURATION_SECONDS),
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

interface Probe {
  width: number
  height: number
  duration: number
}

async function probeVideo(ffprobePath: string, file: string): Promise<Probe> {
  const raw = await run(ffprobePath, [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=width,height:format=duration',
    '-of',
    'json',
    file,
  ])

  try {
    const parsed = JSON.parse(raw) as {
      streams?: { width?: number; height?: number }[]
      format?: { duration?: string }
    }
    const stream = parsed.streams?.[0]
    if (!stream?.width || !stream.height) {
      throw new Error('no video stream')
    }
    return {
      width: stream.width,
      height: stream.height,
      duration: Number(parsed.format?.duration ?? 0) || 0,
    }
  } catch (error) {
    throw unsupported('That file does not contain a video track we can read.', error)
  }
}

/** Spawned with an argument array, never a shell string, so a filename can
 *  never be read as a command. */
function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on('error', (error) =>
      reject(unsupported('Media processing is unavailable on this server.', error)),
    )
    child.on('close', (code) => {
      if (code === 0) resolve(stdout)
      else reject(unsupported('That file could not be processed.', { code, stderr: stderr.slice(0, 400) }))
    })
  })
}
