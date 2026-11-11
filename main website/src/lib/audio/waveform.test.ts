import { describe, expect, it } from 'vitest'
import {
  buildWaveformEnvelope,
  downsamplePcmS16,
  downsamplePeaks,
  isWaveformEnvelope,
  synthesizeWaveform,
} from './waveform'
import { WAVEFORM_BUCKETS, WAVEFORM_VERSION } from './types'

function sineSamples(count: number, amplitude = 1): number[] {
  return Array.from({ length: count }, (_, i) => Math.sin((i / 32) * Math.PI * 2) * amplitude)
}

/** Signed 16-bit little-endian PCM, as ffmpeg emits it. */
function pcmS16(samples: number[]): Uint8Array {
  const buffer = new Uint8Array(samples.length * 2)
  const view = new DataView(buffer.buffer)
  samples.forEach((sample, i) => {
    const clamped = Math.max(-1, Math.min(1, sample))
    view.setInt16(i * 2, Math.round(clamped * 32767), true)
  })
  return buffer
}

describe('downsamplePeaks', () => {
  it('produces exactly the requested bucket count regardless of input length', () => {
    for (const sampleCount of [0, 1, 7, 999, 1000, 1001, 44_100]) {
      expect(downsamplePeaks(sineSamples(sampleCount), 128)).toHaveLength(128)
    }
  })

  it('defaults to the stored bucket count', () => {
    expect(downsamplePeaks(sineSamples(50_000))).toHaveLength(WAVEFORM_BUCKETS)
  })

  it('normalises every peak into 0..1 with at least one bucket at full scale', () => {
    const peaks = downsamplePeaks(sineSamples(20_000, 0.2), 200)
    expect(peaks.every((peak) => peak >= 0 && peak <= 1)).toBe(true)
    // A quietly mastered track still renders full height.
    expect(Math.max(...peaks)).toBe(1)
  })

  it('returns silence for a silent signal rather than dividing by zero', () => {
    const peaks = downsamplePeaks(new Array(5_000).fill(0), 64)
    expect(peaks).toHaveLength(64)
    expect(peaks.every((peak) => peak === 0)).toBe(true)
  })

  it('keeps the loud half louder than the quiet half', () => {
    const samples = [...sineSamples(10_000, 1), ...sineSamples(10_000, 0.1)]
    const peaks = downsamplePeaks(samples, 100)
    const loud = peaks.slice(0, 50).reduce((a, b) => a + b, 0)
    const quiet = peaks.slice(50).reduce((a, b) => a + b, 0)
    expect(loud).toBeGreaterThan(quiet * 5)
  })

  it('never collapses a short file to empty buckets', () => {
    const peaks = downsamplePeaks(sineSamples(10), 50)
    expect(peaks).toHaveLength(50)
    expect(peaks.some((peak) => peak > 0)).toBe(true)
  })

  it('rejects a nonsensical bucket count', () => {
    expect(() => downsamplePeaks(sineSamples(100), 0)).toThrow(TypeError)
    expect(() => downsamplePeaks(sineSamples(100), 1.5)).toThrow(TypeError)
  })
})

describe('downsamplePcmS16', () => {
  it('matches the array-based downsampler on the same signal', () => {
    const samples = sineSamples(8_000, 0.7)
    const fromPcm = downsamplePcmS16(pcmS16(samples), 64)
    const fromArray = downsamplePeaks(samples, 64)
    expect(fromPcm).toHaveLength(64)
    fromPcm.forEach((peak, i) => expect(peak).toBeCloseTo(fromArray[i], 2))
  })

  it('handles an empty decode', () => {
    expect(downsamplePcmS16(new Uint8Array(0), 32)).toEqual(new Array(32).fill(0))
  })

  it('reads a view that does not start at byte zero', () => {
    const pcm = pcmS16(sineSamples(2_000))
    const offset = new Uint8Array(pcm.buffer, 200, pcm.byteLength - 200)
    const peaks = downsamplePcmS16(offset, 40)
    expect(peaks).toHaveLength(40)
    expect(peaks.every((peak) => peak >= 0 && peak <= 1)).toBe(true)
  })
})

describe('buildWaveformEnvelope', () => {
  it('stamps the current version and a rounded duration', () => {
    const envelope = buildWaveformEnvelope([0, 0.5, 1], 187.123456)
    expect(envelope.version).toBe(WAVEFORM_VERSION)
    expect(envelope.duration).toBe(187.123)
    expect(isWaveformEnvelope(envelope)).toBe(true)
  })

  it('rejects malformed stored values', () => {
    expect(isWaveformEnvelope(null)).toBe(false)
    expect(isWaveformEnvelope({ version: 1, duration: 10 })).toBe(false)
    expect(isWaveformEnvelope({ version: 1, duration: 10, peaks: [1.4] })).toBe(false)
  })
})

describe('synthesizeWaveform', () => {
  it('is deterministic for a seed', () => {
    const a = synthesizeWaveform('track-abc', 210)
    const b = synthesizeWaveform('track-abc', 210)
    expect(a).toEqual(b)
  })

  it('differs between seeds', () => {
    const a = synthesizeWaveform('track-abc', 210, 200)
    const b = synthesizeWaveform('track-xyz', 210, 200)
    expect(a.peaks).not.toEqual(b.peaks)
  })

  it('matches the shape of a measured envelope', () => {
    const envelope = synthesizeWaveform('seed', 95.5, 256)
    expect(envelope.peaks).toHaveLength(256)
    expect(envelope.duration).toBe(95.5)
    expect(envelope.version).toBe(WAVEFORM_VERSION)
    expect(envelope.peaks.every((peak) => peak >= 0 && peak <= 1)).toBe(true)
    expect(Math.max(...envelope.peaks)).toBe(1)
    expect(isWaveformEnvelope(envelope)).toBe(true)
  })

  it('fades in and out so the shape reads as a whole track', () => {
    const { peaks } = synthesizeWaveform('fade-check', 180, 1000)
    const middle = peaks.slice(400, 600).reduce((a, b) => a + b, 0) / 200
    expect(peaks[0]).toBeLessThan(middle)
    expect(peaks[peaks.length - 1]).toBeLessThan(middle)
  })
})
