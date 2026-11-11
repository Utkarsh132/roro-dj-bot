import 'server-only'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { getEnv } from '@/lib/env'
import { AppError, badRequest, internal } from '@/lib/errors'
import { decodePcm, isFfmpegAvailable, probeAudio, transcodePreview } from './ffmpeg'
import { buildWaveformEnvelope, downsamplePcmS16, synthesizeWaveform } from './waveform'
import {
  PREVIEW_MAX_SECONDS,
  PREVIEW_MIME_TYPE,
  WAVEFORM_BUCKETS,
  WAVEFORM_SAMPLE_RATE,
  type ProcessAudioOptions,
  type ProcessAudioResult,
  type ProcessedPreview,
} from './types'

/**
 * The audio upload pipeline.
 *
 * Order matters and is the whole point:
 *   1. size check, so nothing large is decoded before it is bounded;
 *   2. probe, so a `.mp3` that is really a zip never reaches an encoder;
 *   3. hash, for dedupe and integrity;
 *   4. preview — lossy, loudness-normalised and clipped, because the preview is
 *      the only thing the public ever plays;
 *   5. waveform peaks, computed once here and stored on the track.
 *
 * The master is opened read-only throughout. Derivatives are written to
 * separate paths; the uploaded file is never rewritten in place.
 */

export async function processAudioUpload(options: ProcessAudioOptions): Promise<ProcessAudioResult> {
  const env = getEnv()
  const sourcePath = path.resolve(options.sourcePath)
  const previewOutputPath = path.resolve(options.previewOutputPath)

  if (sourcePath === previewOutputPath) {
    throw internal('The preview output path must differ from the master path.')
  }

  const maxBytes = options.maxBytes ?? env.media.maxAudioBytes
  const stats = await stat(sourcePath).catch(() => null)
  if (!stats || !stats.isFile()) {
    throw badRequest('The uploaded audio file could not be found.', { sourcePath })
  }
  if (stats.size === 0) {
    throw badRequest('The uploaded audio file is empty.')
  }
  if (stats.size > maxBytes) {
    throw new AppError(
      'PAYLOAD_TOO_LARGE',
      `Audio uploads are limited to ${Math.floor(maxBytes / (1024 * 1024))} MB.`,
      { logDetail: { size: stats.size, maxBytes } },
    )
  }

  const sha256 = await hashFile(sourcePath)
  const buckets = options.waveformBuckets ?? WAVEFORM_BUCKETS
  const previewSeconds = options.previewMaxSeconds ?? PREVIEW_MAX_SECONDS
  const originalName = options.originalName ?? null

  if (!(await isFfmpegAvailable())) {
    if (options.onMissingFfmpeg !== 'synthesize') {
      throw new AppError('NOT_IMPLEMENTED', 'Audio processing is temporarily unavailable.', {
        logDetail: { ffmpegPath: env.media.ffmpegPath, ffprobePath: env.media.ffprobePath },
      })
    }

    // Degradation mode for seeding and ffmpeg-less dev machines. There is no
    // preview, so the caller must not present the track as publicly playable.
    return {
      master: {
        path: sourcePath,
        byteSize: stats.size,
        sha256,
        originalName,
        metadata: {
          durationSeconds: 0,
          sampleRate: 0,
          channels: 0,
          codec: 'unknown',
          bitrateBps: null,
          formatName: 'unknown',
        },
      },
      preview: null,
      waveform: synthesizeWaveform(options.synthesisSeed ?? sha256, 0, buckets),
      isWaveformSynthesized: true,
      durationSeconds: 0,
    }
  }

  const metadata = await probeAudio(sourcePath)

  await mkdir(path.dirname(previewOutputPath), { recursive: true })
  await transcodePreview({
    sourcePath,
    outputPath: previewOutputPath,
    maxSeconds: Math.min(previewSeconds, Math.ceil(metadata.durationSeconds)),
  })

  const preview = await describePreview(previewOutputPath)

  const pcm = await decodePcm({ sourcePath, sampleRate: WAVEFORM_SAMPLE_RATE })
  const peaks = downsamplePcmS16(pcm, buckets)

  return {
    master: { path: sourcePath, byteSize: stats.size, sha256, originalName, metadata },
    preview,
    waveform: buildWaveformEnvelope(peaks, metadata.durationSeconds),
    isWaveformSynthesized: false,
    durationSeconds: metadata.durationSeconds,
  }
}

async function describePreview(previewPath: string): Promise<ProcessedPreview> {
  const stats = await stat(previewPath).catch(() => null)
  if (!stats || stats.size === 0) {
    throw internal('The generated preview file is missing or empty.')
  }

  const metadata = await probeAudio(previewPath)
  return {
    path: previewPath,
    byteSize: stats.size,
    sha256: await hashFile(previewPath),
    mimeType: PREVIEW_MIME_TYPE,
    durationSeconds: metadata.durationSeconds,
    codec: metadata.codec,
    bitrateBps: metadata.bitrateBps,
  }
}

/** Streamed so a 200 MB master never sits in memory just to be hashed. */
async function hashFile(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  const stream = createReadStream(filePath)
  for await (const chunk of stream) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

export {
  decodePcm,
  isFfmpegAvailable,
  probeAudio,
  transcodePreview,
  __resetFfmpegAvailabilityCache,
} from './ffmpeg'

export {
  buildWaveformEnvelope,
  downsamplePcmS16,
  downsamplePeaks,
  isWaveformEnvelope,
  synthesizeWaveform,
} from './waveform'

export * from './types'
