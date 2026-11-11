/**
 * Waveform peaks.
 *
 * Peaks are computed once, at upload, from the decoded master and stored on the
 * track. Playback reads the stored envelope — decoding audio on every render
 * would put an ffmpeg process behind a page view.
 *
 * This module is pure maths on purpose: no ffmpeg, no env, no database. The
 * decode that feeds it lives in `./ffmpeg`, and the orchestration in `./index`.
 */

import {
  WAVEFORM_BUCKETS,
  WAVEFORM_VERSION,
  type WaveformEnvelope,
} from './types'

/** Peaks are stored as JSON, so keep them short — 3 decimals is inaudible. */
const PEAK_PRECISION = 1000

function roundPeak(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  return Math.min(1, Math.round(value * PEAK_PRECISION) / PEAK_PRECISION)
}

/**
 * Downsample an arbitrary-length sample array to exactly `buckets` peaks.
 *
 * Each bucket takes the maximum absolute sample in its slice — a mean would
 * flatten transients and make every track look like the same grey sausage. The
 * result is normalised against the loudest bucket so a quietly-mastered track
 * still renders at full height.
 */
export function downsamplePeaks(
  samples: ArrayLike<number>,
  buckets: number = WAVEFORM_BUCKETS,
): number[] {
  if (!Number.isInteger(buckets) || buckets <= 0) {
    throw new TypeError(`Waveform bucket count must be a positive integer, got ${buckets}`)
  }

  const total = samples.length
  const peaks = new Array<number>(buckets).fill(0)
  if (total === 0) return peaks

  let loudest = 0
  for (let i = 0; i < buckets; i += 1) {
    const start = Math.floor((i * total) / buckets)
    // A short file has fewer samples than buckets; every bucket still reads at
    // least one sample rather than collapsing to zero.
    const end = Math.max(start + 1, Math.floor(((i + 1) * total) / buckets))

    let peak = 0
    for (let j = start; j < end && j < total; j += 1) {
      const magnitude = Math.abs(samples[j])
      if (magnitude > peak) peak = magnitude
    }
    peaks[i] = peak
    if (peak > loudest) loudest = peak
  }

  if (loudest === 0) return peaks.fill(0)
  for (let i = 0; i < buckets; i += 1) peaks[i] = roundPeak(peaks[i] / loudest)
  return peaks
}

/**
 * Downsample raw signed 16-bit little-endian PCM, which is what the ffmpeg
 * decode emits. Reads the buffer in place instead of materialising an
 * intermediate sample array.
 */
export function downsamplePcmS16(
  pcm: Uint8Array,
  buckets: number = WAVEFORM_BUCKETS,
): number[] {
  if (!Number.isInteger(buckets) || buckets <= 0) {
    throw new TypeError(`Waveform bucket count must be a positive integer, got ${buckets}`)
  }

  const sampleCount = Math.floor(pcm.byteLength / 2)
  const peaks = new Array<number>(buckets).fill(0)
  if (sampleCount === 0) return peaks

  const view = new DataView(pcm.buffer, pcm.byteOffset, sampleCount * 2)
  let loudest = 0
  for (let i = 0; i < buckets; i += 1) {
    const start = Math.floor((i * sampleCount) / buckets)
    const end = Math.max(start + 1, Math.floor(((i + 1) * sampleCount) / buckets))

    let peak = 0
    for (let j = start; j < end && j < sampleCount; j += 1) {
      // Int16 minimum is -32768, so dividing by 32768 keeps magnitudes in 0..1.
      const magnitude = Math.abs(view.getInt16(j * 2, true)) / 32768
      if (magnitude > peak) peak = magnitude
    }
    peaks[i] = peak
    if (peak > loudest) loudest = peak
  }

  if (loudest === 0) return peaks.fill(0)
  for (let i = 0; i < buckets; i += 1) peaks[i] = roundPeak(peaks[i] / loudest)
  return peaks
}

export function buildWaveformEnvelope(
  peaks: number[],
  durationSeconds: number,
  version: number = WAVEFORM_VERSION,
): WaveformEnvelope {
  return {
    version,
    peaks,
    duration: Number.isFinite(durationSeconds) && durationSeconds > 0
      ? Math.round(durationSeconds * 1000) / 1000
      : 0,
  }
}

/** Narrow a `Track.waveformPeaks` JSON column back to a usable envelope. */
export function isWaveformEnvelope(value: unknown): value is WaveformEnvelope {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<WaveformEnvelope>
  return (
    typeof candidate.version === 'number' &&
    typeof candidate.duration === 'number' &&
    Array.isArray(candidate.peaks) &&
    candidate.peaks.every((peak) => typeof peak === 'number' && peak >= 0 && peak <= 1)
  )
}

/** Read both historical flat peaks and the versioned worker envelope. */
export function readWaveformPeaks(value: unknown): number[] | null {
  const peaks = isWaveformEnvelope(value) ? value.peaks : value
  return Array.isArray(peaks) && peaks.length > 0
    && peaks.every((peak) => typeof peak === 'number' && Number.isFinite(peak) && peak >= 0 && peak <= 1)
    ? peaks : null
}

// ---------------------------------------------------------------------------
// Deterministic synthesis (seeding, tests, ffmpeg-less machines)
// ---------------------------------------------------------------------------

function hashSeed(seed: string): number {
  // FNV-1a: small, dependency-free, and good enough to decorrelate seeds.
  let hash = 0x811c9dc5
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

function mulberry32(state: number): () => number {
  let value = state >>> 0
  return () => {
    value = (value + 0x6d2b79f5) >>> 0
    let t = value
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Plausible peaks for a track whose audio was never decoded — demo seeding and
 * unit tests on machines without ffmpeg.
 *
 * Deterministic in `seed`, so the same demo track renders identically on every
 * machine and every reseed. Callers must never present synthesised peaks as a
 * measurement of real audio.
 */
export function synthesizeWaveform(
  seed: string,
  durationSeconds: number,
  buckets: number = WAVEFORM_BUCKETS,
): WaveformEnvelope {
  if (!Number.isInteger(buckets) || buckets <= 0) {
    throw new TypeError(`Waveform bucket count must be a positive integer, got ${buckets}`)
  }

  const random = mulberry32(hashSeed(seed))
  // Four to seven sections gives an intro/verse/drop feel rather than noise.
  const sectionCount = 4 + Math.floor(random() * 4)
  const sectionLevels = Array.from({ length: sectionCount }, () => 0.35 + random() * 0.6)
  const beatsPerBucket = 6 + Math.floor(random() * 6)

  const peaks = new Array<number>(buckets)
  for (let i = 0; i < buckets; i += 1) {
    const position = i / buckets
    const section = sectionLevels[Math.min(sectionCount - 1, Math.floor(position * sectionCount))]
    // Fade the first and last 3% so the shape reads as a whole track.
    const fadeIn = Math.min(1, position / 0.03)
    const fadeOut = Math.min(1, (1 - position) / 0.03)
    const pulse = 0.75 + 0.25 * Math.sin(position * Math.PI * 2 * beatsPerBucket)
    const jitter = 0.85 + random() * 0.3
    peaks[i] = roundPeak(section * pulse * jitter * fadeIn * fadeOut)
  }

  const loudest = peaks.reduce((max, peak) => (peak > max ? peak : max), 0)
  if (loudest > 0) {
    for (let i = 0; i < buckets; i += 1) peaks[i] = roundPeak(peaks[i] / loudest)
  }

  return buildWaveformEnvelope(peaks, durationSeconds)
}
