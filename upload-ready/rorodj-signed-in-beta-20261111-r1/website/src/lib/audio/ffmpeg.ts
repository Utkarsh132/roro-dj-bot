import 'server-only'
import { spawn } from 'node:child_process'
import { open } from 'node:fs/promises'
import path from 'node:path'
import { getEnv } from '@/lib/env'
import { AppError, badRequest, internal } from '@/lib/errors'
import {
  PREVIEW_BITRATE_KBPS,
  PREVIEW_CHANNELS,
  PREVIEW_CODEC,
  PREVIEW_LOUDNESS_LUFS,
  PREVIEW_LOUDNESS_RANGE,
  PREVIEW_MAX_SECONDS,
  PREVIEW_SAMPLE_RATE,
  PREVIEW_TRUE_PEAK_DB,
  WAVEFORM_SAMPLE_RATE,
  type AudioMetadata,
} from './types'

/**
 * ffmpeg / ffprobe adapter.
 *
 * Every invocation goes through `run`, which spawns the binary with an argument
 * array — never a shell string, so a filename can never become a command. Two
 * further rules keep an untrusted upload from taking the box down: a hard
 * timeout kills a hung decode, and bounded stdout protects the accumulator.
 * These limits do not constitute a total codec-process memory sandbox.
 */

const PROBE_TIMEOUT_MS = 20_000
const TRANSCODE_TIMEOUT_MS = 180_000
const DECODE_TIMEOUT_MS = 180_000

const PROBE_MAX_OUTPUT_BYTES = 2 * 1024 * 1024
const TRANSCODE_MAX_OUTPUT_BYTES = 1 * 1024 * 1024 // writes to a file; stdout is only diagnostics
/** 8 kHz mono s16 — 64 MB is about 70 minutes of audio. */
const DECODE_MAX_OUTPUT_BYTES = 64 * 1024 * 1024
const STDERR_CAPTURE_BYTES = 16 * 1024

interface RunOptions {
  timeoutMs: number
  maxOutputBytes: number
}

interface RunResult {
  stdout: Buffer
  stderr: string
}

class FfmpegError extends Error {
  constructor(
    message: string,
    readonly detail: { binary: string; args: string[]; exitCode: number | null; stderr: string },
  ) {
    super(message)
    this.name = 'FfmpegError'
  }
}

function run(binary: string, args: string[], options: RunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      // No `shell`, ever: arguments stay data instead of becoming syntax.
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'] as const,
      // A media tool has no business reading the app's secrets. Next augments
      // ProcessEnv with required keys, so this deliberately-minimal env has to
      // be asserted rather than inferred.
      env: {
        PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
        LANG: 'C',
      } as unknown as NodeJS.ProcessEnv,
    })

    const stdoutChunks: Buffer[] = []
    let stdoutBytes = 0
    let stderr = ''
    let settled = false
    let killedFor: 'timeout' | 'output-limit' | null = null

    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
    }

    const timer = setTimeout(() => {
      killedFor = 'timeout'
      child.kill('SIGKILL')
    }, options.timeoutMs)

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength
      if (stdoutBytes > options.maxOutputBytes) {
        killedFor = 'output-limit'
        child.kill('SIGKILL')
        return
      }
      stdoutChunks.push(chunk)
    })

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < STDERR_CAPTURE_BYTES) stderr += chunk.toString('utf8')
    })

    child.on('error', (error) => {
      finish(() => reject(error))
    })

    child.on('close', (code) => {
      finish(() => {
        if (killedFor === 'timeout') {
          reject(
            new FfmpegError(`${path.basename(binary)} timed out after ${options.timeoutMs}ms`, {
              binary,
              args,
              exitCode: code,
              stderr,
            }),
          )
          return
        }
        if (killedFor === 'output-limit') {
          reject(
            new FfmpegError(`${path.basename(binary)} exceeded the ${options.maxOutputBytes} byte output limit`, {
              binary,
              args,
              exitCode: code,
              stderr,
            }),
          )
          return
        }
        if (code !== 0) {
          reject(
            new FfmpegError(`${path.basename(binary)} exited with code ${code}`, {
              binary,
              args,
              exitCode: code,
              stderr: stderr.slice(-STDERR_CAPTURE_BYTES),
            }),
          )
          return
        }
        resolve({ stdout: Buffer.concat(stdoutChunks), stderr })
      })
    })
  })
}

/**
 * Absolute paths only. A relative path could start with `-`, and ffmpeg would
 * read it as an option rather than a file — argument arrays stop shell
 * injection, not option injection.
 */
function assertSafePath(value: string, label: string): string {
  if (!value || !path.isAbsolute(value)) {
    throw badRequest(`${label} must be an absolute path.`, { value })
  }
  if (value.includes('\0')) {
    throw badRequest(`${label} contains an illegal character.`)
  }
  return path.normalize(value)
}

/** Select only a real single-file audio demuxer from a bounded header read.
 * Uploaded playlists must never reach automatic format/protocol discovery.
 * Filename/MIME are deliberately irrelevant; FFmpeg validates the full file.
 */
async function audioInputArguments(source: string): Promise<string[]> {
  const handle = await open(source, 'r')
  const header = Buffer.alloc(16)
  let length: number
  try { length = (await handle.read(header, 0, header.length, 0)).bytesRead }
  finally { await handle.close() }
  const first = header.subarray(0, 4).toString('ascii')
  const atom = header.subarray(4, 8).toString('ascii')
  const kind = header.subarray(8, 12).toString('ascii')
  let demuxer: string | undefined
  if (length >= 12 && ['RIFF', 'RIFX', 'RF64'].includes(first) && kind === 'WAVE') demuxer = 'wav'
  else if (length >= 12 && first === 'FORM' && ['AIFF', 'AIFC'].includes(kind)) demuxer = 'aiff'
  else if (first === 'fLaC') demuxer = 'flac'
  else if (first === 'OggS') demuxer = 'ogg'
  else if (length >= 8 && ['ftyp', 'moov', 'mdat', 'free', 'skip', 'wide'].includes(atom)) demuxer = 'mov'
  else if (header.subarray(0, 3).toString('ascii') === 'ID3'
    || (length >= 2 && header[0] === 0xff && (header[1] & 0xe0) === 0xe0 && (header[1] & 0x06) !== 0)) demuxer = 'mp3'
  else if (length >= 2 && header[0] === 0xff && (header[1] & 0xf6) === 0xf0) demuxer = 'aac'
  if (!demuxer) throw new AppError('UNSUPPORTED_MEDIA_TYPE', 'Choose a WAV, AIFF, MP3, FLAC, OGG or M4A audio file. Playlists are not supported.')
  return ['-protocol_whitelist', 'file,pipe', '-format_whitelist', demuxer, '-f', demuxer,
    ...(demuxer === 'mov' ? ['-enable_drefs', '0', '-use_absolute_path', '0'] : []), '-i', source]
}

function binaries(): { ffmpeg: string; ffprobe: string } {
  const { media } = getEnv()
  return { ffmpeg: media.ffmpegPath, ffprobe: media.ffprobePath }
}

let availability: Promise<boolean> | undefined

/**
 * Whether both binaries can actually be executed. Cached for the process
 * lifetime so callers can probe it cheaply and degrade instead of throwing —
 * seeding and dev machines are allowed to run without ffmpeg.
 */
export function isFfmpegAvailable(): Promise<boolean> {
  if (!availability) {
    const { ffmpeg, ffprobe } = binaries()
    const check = (binary: string) =>
      run(binary, ['-version'], { timeoutMs: 5_000, maxOutputBytes: 256 * 1024 })
        .then(() => true)
        .catch(() => false)

    availability = Promise.all([check(ffmpeg), check(ffprobe)]).then(([a, b]) => a && b)
  }
  return availability
}

/** Test/seed helper: forget the cached probe so a changed env is picked up. */
export function __resetFfmpegAvailabilityCache(): void {
  availability = undefined
}

interface ProbeStream {
  codec_type?: string
  codec_name?: string
  sample_rate?: string
  channels?: number
  duration?: string
  bit_rate?: string
  disposition?: Record<string, number>
}

interface ProbeOutput {
  streams?: ProbeStream[]
  format?: { duration?: string; bit_rate?: string; format_name?: string }
}

function toNumber(value: string | undefined): number | null {
  if (value === undefined) return null
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * Identify a file by decoding its header, not by trusting its extension or the
 * browser-supplied MIME type. Anything without a real audio stream is rejected
 * here, before the pipeline spends CPU on it.
 */
export async function probeAudio(filePath: string): Promise<AudioMetadata> {
  const source = assertSafePath(filePath, 'Audio source path')
  const input = await audioInputArguments(source)
  const { ffprobe } = binaries()

  let raw: RunResult
  try {
    raw = await run(
      ffprobe,
      [
        '-v', 'error',
        '-print_format', 'json',
        '-show_format',
        '-show_streams',
        ...input,
      ],
      { timeoutMs: PROBE_TIMEOUT_MS, maxOutputBytes: PROBE_MAX_OUTPUT_BYTES },
    )
  } catch (error) {
    throw new AppError('UNSUPPORTED_MEDIA_TYPE', 'That file could not be read as audio.', {
      cause: error,
      logDetail: error instanceof FfmpegError ? error.detail : error,
    })
  }

  let parsed: ProbeOutput
  try {
    parsed = JSON.parse(raw.stdout.toString('utf8')) as ProbeOutput
  } catch (error) {
    throw internal('Audio inspection failed.', error)
  }

  const streams = parsed.streams ?? []
  const audio = streams.find((stream) => stream.codec_type === 'audio')
  if (!audio) {
    throw new AppError('UNSUPPORTED_MEDIA_TYPE', 'That file does not contain an audio track.')
  }

  // Cover art arrives as an attached-picture video stream and is fine; a real
  // video stream means this is not an audio upload and is refused.
  const hasVideo = streams.some(
    (stream) => stream.codec_type === 'video' && (stream.disposition?.attached_pic ?? 0) !== 1,
  )
  if (hasVideo) {
    throw new AppError('UNSUPPORTED_MEDIA_TYPE', 'Video files cannot be uploaded as tracks.')
  }

  const duration = toNumber(audio.duration) ?? toNumber(parsed.format?.duration)
  if (duration === null || duration <= 0) {
    throw new AppError('UNSUPPORTED_MEDIA_TYPE', 'That audio file has no playable duration.')
  }

  return {
    durationSeconds: duration,
    sampleRate: toNumber(audio.sample_rate) ?? 0,
    channels: audio.channels ?? 0,
    codec: audio.codec_name ?? 'unknown',
    bitrateBps: toNumber(audio.bit_rate) ?? toNumber(parsed.format?.bit_rate),
    formatName: parsed.format?.format_name ?? 'unknown',
  }
}

export interface TranscodePreviewOptions {
  sourcePath: string
  outputPath: string
  maxSeconds?: number
  bitrateKbps?: number
}

/**
 * Produce the lossy, loudness-normalised, time-limited preview.
 *
 * Writes to `outputPath` and only ever reads `sourcePath`: the master is the
 * one artefact a producer cannot re-create, so nothing in this pipeline may
 * write over it.
 */
export async function transcodePreview(options: TranscodePreviewOptions): Promise<void> {
  const source = assertSafePath(options.sourcePath, 'Audio source path')
  const output = assertSafePath(options.outputPath, 'Preview output path')
  if (source === output) {
    throw internal('Refusing to write a preview over the master file.')
  }
  const input = await audioInputArguments(source)

  const maxSeconds = Math.max(1, Math.floor(options.maxSeconds ?? PREVIEW_MAX_SECONDS))
  const bitrate = Math.max(32, Math.floor(options.bitrateKbps ?? PREVIEW_BITRATE_KBPS))
  const { ffmpeg } = binaries()

  try {
    await run(
      ffmpeg,
      [
        '-nostdin',
        '-hide_banner',
        '-v', 'error',
        ...input,
        // Take exactly one audio stream and drop any attached artwork.
        '-map', '0:a:0',
        '-vn',
        '-t', String(maxSeconds),
        '-af', `loudnorm=I=${PREVIEW_LOUDNESS_LUFS}:TP=${PREVIEW_TRUE_PEAK_DB}:LRA=${PREVIEW_LOUDNESS_RANGE}`,
        '-c:a', PREVIEW_CODEC,
        '-b:a', `${bitrate}k`,
        '-ar', String(PREVIEW_SAMPLE_RATE),
        '-ac', String(PREVIEW_CHANNELS),
        // Tags in a master often carry the producer's real name and local paths;
        // the public preview ships none of it.
        '-map_metadata', '-1',
        '-movflags', '+faststart',
        '-f', 'mp4',
        '-y', output,
      ],
      { timeoutMs: TRANSCODE_TIMEOUT_MS, maxOutputBytes: TRANSCODE_MAX_OUTPUT_BYTES },
    )
  } catch (error) {
    throw internal('The audio preview could not be generated.', error)
  }
}

export interface DecodePcmOptions {
  sourcePath: string
  sampleRate?: number
  maxSeconds?: number
}

/**
 * Decode to raw mono signed-16-bit PCM on stdout, for waveform analysis. The
 * sample rate is deliberately tiny — peaks need shape, not fidelity, and a
 * low rate keeps the bounded stdout buffer meaningful for long tracks.
 */
export async function decodePcm(options: DecodePcmOptions): Promise<Buffer> {
  const source = assertSafePath(options.sourcePath, 'Audio source path')
  const input = await audioInputArguments(source)
  const sampleRate = Math.max(1000, Math.floor(options.sampleRate ?? WAVEFORM_SAMPLE_RATE))
  const { ffmpeg } = binaries()

  const args = [
    '-nostdin',
    '-hide_banner',
    '-v', 'error',
    ...input,
    '-map', '0:a:0',
    '-vn',
    ...(options.maxSeconds ? ['-t', String(Math.max(1, Math.floor(options.maxSeconds)))] : []),
    '-ac', '1',
    '-ar', String(sampleRate),
    '-f', 's16le',
    'pipe:1',
  ]

  try {
    const { stdout } = await run(ffmpeg, args, {
      timeoutMs: DECODE_TIMEOUT_MS,
      maxOutputBytes: DECODE_MAX_OUTPUT_BYTES,
    })
    return stdout
  } catch (error) {
    throw internal('The audio file could not be decoded.', error)
  }
}
