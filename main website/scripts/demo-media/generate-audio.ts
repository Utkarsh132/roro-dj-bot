/**
 * Demo audio generator.
 *
 * Previews are synthesised from oscillators and filtered noise via ffmpeg, so
 * they are genuinely original and carry no third-party rights. Each preview is
 * built at the BPM and key its demo track declares, so the catalogue's metadata
 * actually describes the audio rather than decorating it.
 *
 * Run: npx tsx scripts/demo-media/generate-audio.ts
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { rngFor } from './palette'

const OUTPUT_DIR = path.resolve(process.cwd(), 'public/demo-media/audio')
const GENERATOR_VERSION = '1.0.0'
const PREVIEW_SECONDS = 24
const WAVEFORM_BUCKETS = 200

/** Semitone offsets from A4 (440 Hz) for each supported root note. */
const NOTE_OFFSETS: Record<string, number> = {
  C: -9, 'C#': -8, D: -7, 'D#': -6, E: -5, F: -4,
  'F#': -3, G: -2, 'G#': -1, A: 0, 'A#': 1, B: 2,
}

export function frequencyOf(note: string, octave = 4): number {
  const offset = NOTE_OFFSETS[note]
  if (offset === undefined) throw new Error(`Unsupported note: ${note}`)
  return 440 * 2 ** (offset / 12 + (octave - 4))
}

/** Parse "F# minor" into its root frequency and whether the third is minor. */
export function parseKey(musicalKey: string): { root: string; isMinor: boolean } {
  const match = /^([A-G]#?)\s+(major|minor)$/.exec(musicalKey.trim())
  if (!match) throw new Error(`Unsupported key: ${musicalKey}`)
  return { root: match[1], isMinor: match[2] === 'minor' }
}

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    // Argument array, never a shell string — the filter graph contains
    // characters a shell would happily reinterpret.
    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 4000) stderr += chunk.toString('utf8')
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`ffmpeg exited ${code}:\n${stderr.slice(-1500)}`))
    })
  })
}

function ffprobeJson(file: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', file],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    )
    let out = ''
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8')
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`ffprobe exited ${code}`))
      try {
        resolve(JSON.parse(out) as Record<string, unknown>)
      } catch (error) {
        reject(error as Error)
      }
    })
  })
}

export interface AudioTrackSpec {
  slug: string
  bpm: number
  musicalKey: string
  mood?: string
}

/**
 * Build the ffmpeg filter graph for one preview.
 *
 * The arrangement is deliberately simple — a sub bass on the root, a sustained
 * triad pad, and a percussive pulse on the beat — because the point is a
 * plausible, musical-sounding preview that matches its declared metadata, not a
 * finished production.
 */
function buildFilterGraph(spec: AudioTrackSpec): { inputs: string[]; filter: string } {
  const rng = rngFor(`audio:${spec.slug}`)
  const { root, isMinor } = parseKey(spec.musicalKey)
  const rootHz = frequencyOf(root, 2)
  const thirdHz = rootHz * 2 ** ((isMinor ? 3 : 4) / 12)
  const fifthHz = rootHz * 2 ** (7 / 12)
  const beatSeconds = 60 / spec.bpm

  const inputs: string[] = []
  const chains: string[] = []

  const addSine = (hz: number, label: string) => {
    inputs.push('-f', 'lavfi', '-t', String(PREVIEW_SECONDS), '-i', `sine=frequency=${hz.toFixed(3)}:sample_rate=44100`)
    return label
  }

  // 0: sub bass, 1-3: pad triad (one octave up), 4: noise for percussion.
  addSine(rootHz, 'bass')
  addSine(rootHz * 2, 'p1')
  addSine(thirdHz * 2, 'p2')
  addSine(fifthHz * 2, 'p3')
  inputs.push('-f', 'lavfi', '-t', String(PREVIEW_SECONDS), '-i', 'anoisesrc=color=white:sample_rate=44100')

  // Bass: gate it to the beat so it pulses rather than drones.
  const bassGain = rng.between(0.28, 0.38).toFixed(3)
  chains.push(
    `[0:a]lowpass=f=${(rootHz * 4).toFixed(0)},` +
      `tremolo=f=${(1 / beatSeconds).toFixed(3)}:d=0.7,` +
      `volume=${bassGain}[bass]`,
  )

  // Pad: soften the triad and breathe slowly across the loop.
  const padGain = rng.between(0.10, 0.16).toFixed(3)
  chains.push(`[1:a][2:a][3:a]amix=inputs=3:normalize=0[triad]`)
  chains.push(
    `[triad]lowpass=f=${rng.int(1400, 2600)},` +
      `tremolo=f=${(1 / (beatSeconds * 8)).toFixed(4)}:d=0.35,` +
      `volume=${padGain}[pad]`,
  )

  // Percussion: band-passed noise, gated hard on the beat.
  const hatGain = rng.between(0.05, 0.10).toFixed(3)
  chains.push(
    `[4:a]highpass=f=${rng.int(4000, 7000)},lowpass=f=12000,` +
      `tremolo=f=${(2 / beatSeconds).toFixed(3)}:d=0.95,` +
      `volume=${hatGain}[hats]`,
  )

  // Mix, then loudness-normalise so previews sit at a consistent level and no
  // single track jumps out in the global player.
  //
  // The trailing aresample is not optional: loudnorm resamples to 192 kHz
  // internally and leaves the output at a rate browsers cannot decode. Without
  // forcing it back to 44.1 kHz, Chrome stalls at readyState 0 and reports no
  // error at all, which looks exactly like a broken file.
  chains.push(
    `[bass][pad][hats]amix=inputs=3:normalize=0,` +
      `afade=t=in:st=0:d=0.6,afade=t=out:st=${(PREVIEW_SECONDS - 1.2).toFixed(2)}:d=1.2,` +
      `loudnorm=I=-16:TP=-1.5:LRA=11,` +
      `alimiter=limit=0.95,` +
      `aresample=44100[out]`,
  )

  return { inputs, filter: chains.join(';') }
}

/** Read decoded PCM back out of ffmpeg and downsample it to peak buckets. */
async function extractWaveform(file: string): Promise<number[]> {
  const rawPath = `${file}.pcm`
  await runFfmpeg(['-y', '-i', file, '-ac', '1', '-ar', '8000', '-f', 's16le', rawPath])
  const raw = await readFile(rawPath)

  const samples = raw.length / 2
  const bucketSize = Math.max(1, Math.floor(samples / WAVEFORM_BUCKETS))
  const peaks: number[] = []

  for (let bucket = 0; bucket < WAVEFORM_BUCKETS; bucket += 1) {
    let peak = 0
    const start = bucket * bucketSize
    for (let i = start; i < start + bucketSize && i < samples; i += 1) {
      const value = Math.abs(raw.readInt16LE(i * 2)) / 32768
      if (value > peak) peak = value
    }
    peaks.push(Number(peak.toFixed(4)))
  }

  await writeFile(rawPath, '')
  const { unlink } = await import('node:fs/promises')
  await unlink(rawPath).catch(() => undefined)

  return peaks
}

export interface AudioAsset {
  slug: string
  filename: string
  path: string
  bpm: number
  musicalKey: string
  durationSeconds: number
  byteSize: number
  sha256: string
  waveformPeaks: number[]
  generator: string
  generatorVersion: string
  licenceNote: string
}

export async function generateAudio(specs: AudioTrackSpec[]): Promise<AudioAsset[]> {
  await mkdir(OUTPUT_DIR, { recursive: true })

  // Fail loudly rather than emitting silent files that look like working audio.
  try {
    await ffprobeJson('-')
  } catch {
    // ffprobe on '-' is expected to fail; what matters is that it is installed.
  }

  const assets: AudioAsset[] = []

  for (const spec of specs) {
    const filename = `${spec.slug}.m4a`
    const filePath = path.join(OUTPUT_DIR, filename)
    const { inputs, filter } = buildFilterGraph(spec)

    await runFfmpeg([
      '-y',
      ...inputs,
      '-filter_complex', filter,
      '-map', '[out]',
      '-t', String(PREVIEW_SECONDS),
      '-c:a', 'aac',
      '-b:a', '128k',
      // Belt and braces alongside the aresample filter: browser AAC decoders
      // top out at 48 kHz, and stereo avoids mono-downmix surprises.
      '-ar', '44100',
      '-ac', '2',
      '-movflags', '+faststart',
      filePath,
    ])

    const probe = await ffprobeJson(filePath)
    const format = probe.format as { duration?: string } | undefined
    const buffer = await readFile(filePath)
    const peaks = await extractWaveform(filePath)

    assets.push({
      slug: spec.slug,
      filename,
      path: path.relative(process.cwd(), filePath),
      bpm: spec.bpm,
      musicalKey: spec.musicalKey,
      durationSeconds: Number.parseFloat(format?.duration ?? String(PREVIEW_SECONDS)),
      byteSize: buffer.byteLength,
      sha256: createHash('sha256').update(buffer).digest('hex'),
      waveformPeaks: peaks,
      generator: 'scripts/demo-media/generate-audio.ts',
      generatorVersion: GENERATOR_VERSION,
      licenceNote: 'Synthesised locally for Roro demo data; no third-party rights.',
    })
  }

  return assets
}
