/**
 * Audio pipeline types and tuning constants.
 *
 * Deliberately dependency-free: the waveform maths and the seed-time synthesiser
 * import this module, and neither may drag in `server-only`, env or ffmpeg.
 */

/** What ffprobe tells us about a file. Never inferred from a filename or MIME. */
export interface AudioMetadata {
  durationSeconds: number
  sampleRate: number
  channels: number
  codec: string
  /** Null when the container reports no usable bitrate (e.g. raw PCM streams). */
  bitrateBps: number | null
  formatName: string
}

/**
 * Stored on `Track.waveformPeaks` alongside `Track.waveformVersion`. Computed
 * once at upload; the player reads it back and never recomputes.
 */
export interface WaveformEnvelope {
  version: number
  /** Fixed-length, normalised 0..1 peaks. */
  peaks: number[]
  /** Seconds the peaks span — the full master, not the preview. */
  duration: number
}

export interface ProcessedMaster {
  path: string
  byteSize: number
  sha256: string
  originalName: string | null
  metadata: AudioMetadata
}

export interface ProcessedPreview {
  path: string
  byteSize: number
  sha256: string
  mimeType: string
  durationSeconds: number
  codec: string
  bitrateBps: number | null
}

export interface ProcessAudioResult {
  master: ProcessedMaster
  /**
   * Null only when the pipeline ran in `synthesize` degradation mode, which
   * callers must surface rather than presenting a track as publicly playable.
   */
  preview: ProcessedPreview | null
  waveform: WaveformEnvelope
  /** True when peaks were synthesised because ffmpeg was unavailable. */
  isWaveformSynthesized: boolean
  durationSeconds: number
}

export interface ProcessAudioOptions {
  /** Absolute path to the uploaded master. Read-only for the whole pipeline. */
  sourcePath: string
  /** Absolute path the preview is written to. Must differ from `sourcePath`. */
  previewOutputPath: string
  previewMaxSeconds?: number
  waveformBuckets?: number
  originalName?: string | null
  /** Defaults to `env.media.maxAudioBytes`. */
  maxBytes?: number
  /**
   * What to do when ffmpeg is missing. `throw` (default) is right for uploads;
   * `synthesize` lets the seed script run on a machine without ffmpeg, and is
   * reported back through `isWaveformSynthesized`.
   */
  onMissingFfmpeg?: 'throw' | 'synthesize'
  /** Seed for synthesised peaks in degradation mode. Defaults to the file hash. */
  synthesisSeed?: string
}

// ---------------------------------------------------------------------------
// Tuning
// ---------------------------------------------------------------------------

/** Bump when the peak encoding changes, so stale envelopes can be detected. */
export const WAVEFORM_VERSION = 1
export const WAVEFORM_BUCKETS = 1000
/** Peaks only need envelope shape, so the decode runs mono at telephone rate. */
export const WAVEFORM_SAMPLE_RATE = 8000

/** The public plays the preview; the master is never served. */
export const PREVIEW_MAX_SECONDS = 120
export const PREVIEW_SAMPLE_RATE = 44100
export const PREVIEW_CHANNELS = 2
export const PREVIEW_BITRATE_KBPS = 128
export const PREVIEW_CODEC = 'aac'
export const PREVIEW_MIME_TYPE = 'audio/mp4'
export const PREVIEW_EXTENSION = '.m4a'

/** Streaming-style loudness target, so previews do not jump in volume. */
export const PREVIEW_LOUDNESS_LUFS = -14
export const PREVIEW_TRUE_PEAK_DB = -1.5
export const PREVIEW_LOUDNESS_RANGE = 11
