import 'server-only'
import sharp from 'sharp'
import type { Metadata, Sharp } from 'sharp'
import type { AssetPurpose } from '../generated/prisma'
import { getEnv } from './env'
import { AppError, badRequest } from './errors'

/**
 * Image ingestion.
 *
 * Everything here exists because an uploaded image is hostile input until it has
 * been decoded:
 *
 *  * **The declared type is never trusted.** A file called `avatar.png` sent as
 *    `image/png` is only an image if libvips can decode it as one. The stored
 *    MIME type comes from the decoder, never from the client.
 *  * **Metadata is dropped.** A phone photo carries GPS coordinates, a device
 *    serial and a timestamp; re-publishing that with a profile picture is a
 *    privacy leak, so every output is re-encoded without metadata.
 *  * **Dimensions are checked before decoding.** A 74-byte PNG can declare
 *    40000×40000, which is 6.4 GB of pixels once expanded. The header is read
 *    first and absurd dimensions are refused before any decode is attempted.
 *  * **SVG is refused outright.** It is a script container that browsers execute,
 *    not a picture format, and nothing on Roro needs users to upload one.
 */

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

/**
 * Pixel ceiling applied to the *declared* dimensions before decoding, and again
 * to libvips itself. 40 MP comfortably clears any real camera output while
 * capping the memory a single upload can ask for at roughly 160 MB of RGBA.
 */
export const MAX_IMAGE_PIXELS = 40_000_000

/** No legitimate upload is this long on one edge; panoramas included. */
export const MAX_IMAGE_DIMENSION = 12_000

/** Containers we are willing to decode. Deliberately short. */
export type ImageContainer = 'jpeg' | 'png' | 'webp' | 'gif' | 'avif'

/** What `sharp` may report for an accepted container — AVIF arrives as HEIF on
 * some libvips builds, so both names map to the same allowed container. */
const DECODER_FORMATS: Record<string, ImageContainer> = {
  jpeg: 'jpeg',
  png: 'png',
  webp: 'webp',
  gif: 'gif',
  avif: 'avif',
  heif: 'avif',
}

export const IMAGE_MIME_TYPES: Record<ImageContainer | 'svg', string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  svg: 'image/svg+xml',
}

export const WEBP_MIME_TYPE = 'image/webp'
export const JPEG_MIME_TYPE = 'image/jpeg'

// ---------------------------------------------------------------------------
// Per-purpose output sizes
// ---------------------------------------------------------------------------

/** The `AssetPurpose` values whose bytes are always processed as images. */
export type ImagePurpose = Extract<
  AssetPurpose,
  'AVATAR' | 'COVER_IMAGE' | 'PORTFOLIO_ARTWORK' | 'TRACK_ARTWORK' | 'SERVICE_IMAGE' | 'POST_IMAGE'
>

export interface ImagePurposeSpec {
  readonly width: number
  readonly height: number
  /** `cover` crops to an exact frame; `inside` preserves the author's framing. */
  readonly fit: 'cover' | 'inside'
  readonly thumbWidth: number
  readonly thumbHeight: number
  readonly thumbFit: 'cover' | 'inside'
  readonly quality: number
}

/**
 * Output sizes are bounded per purpose rather than globally: an avatar rendered
 * at 40px never needs 4000px of source, and storing one is only a bill and a
 * slow page. Photographic uploads (posts, portfolio) keep their aspect ratio;
 * slots with a fixed frame in the UI (avatar, banner, artwork) are cropped so
 * the layout cannot be broken by an unusual aspect ratio.
 */
export const IMAGE_PURPOSE_SPECS: Record<ImagePurpose, ImagePurposeSpec> = {
  AVATAR: { width: 512, height: 512, fit: 'cover', thumbWidth: 128, thumbHeight: 128, thumbFit: 'cover', quality: 82 },
  COVER_IMAGE: { width: 1920, height: 480, fit: 'cover', thumbWidth: 640, thumbHeight: 160, thumbFit: 'cover', quality: 80 },
  TRACK_ARTWORK: { width: 1400, height: 1400, fit: 'cover', thumbWidth: 320, thumbHeight: 320, thumbFit: 'cover', quality: 82 },
  PORTFOLIO_ARTWORK: { width: 1600, height: 1600, fit: 'inside', thumbWidth: 400, thumbHeight: 400, thumbFit: 'cover', quality: 82 },
  SERVICE_IMAGE: { width: 1280, height: 720, fit: 'cover', thumbWidth: 400, thumbHeight: 225, thumbFit: 'cover', quality: 80 },
  POST_IMAGE: { width: 1600, height: 1600, fit: 'inside', thumbWidth: 480, thumbHeight: 480, thumbFit: 'cover', quality: 80 },
}

export function isImagePurpose(purpose: AssetPurpose | string): purpose is ImagePurpose {
  return Object.prototype.hasOwnProperty.call(IMAGE_PURPOSE_SPECS, purpose)
}

export function imagePurposeSpec(purpose: AssetPurpose | string): ImagePurposeSpec {
  if (!isImagePurpose(purpose)) throw badRequest('That asset purpose does not accept images.', { purpose })
  return IMAGE_PURPOSE_SPECS[purpose]
}

// ---------------------------------------------------------------------------
// Result shape
// ---------------------------------------------------------------------------

/**
 * `primary` is the canonical rendition; the `-jpeg` variants exist only as a
 * fallback for clients that cannot display WebP, and are never the stored truth.
 */
export type ImageVariantName = 'primary' | 'primary-jpeg' | 'thumb' | 'thumb-jpeg'

export interface ImageVariant {
  buffer: Buffer
  width: number
  height: number
  mimeType: string
  byteSize: number
  variant: ImageVariantName
}

export interface ImageSourceInfo {
  container: ImageContainer
  width: number
  height: number
  byteSize: number
  /** True when the upload carried EXIF/XMP/ICC that this module discarded. */
  hadMetadata: boolean
}

export interface ProcessImageResult {
  /** Ordered: primary, primary-jpeg, thumb, thumb-jpeg. */
  variants: ImageVariant[]
  primary: ImageVariant
  fallback: ImageVariant
  thumbnail: ImageVariant
  thumbnailFallback: ImageVariant
  source: ImageSourceInfo
}

export interface ProcessImageOptions {
  purpose: AssetPurpose | ImagePurpose
  /** Defaults to `env.media.maxImageBytes`. Only ever lowers the ceiling. */
  maxBytes?: number
}

// ---------------------------------------------------------------------------
// Sniffing
// ---------------------------------------------------------------------------

function startsWith(buffer: Buffer, bytes: number[], offset = 0): boolean {
  if (buffer.length < offset + bytes.length) return false
  return bytes.every((byte, index) => buffer[offset + index] === byte)
}

const AVIF_BRANDS = new Set(['avif', 'avis'])

/**
 * Identify a container from its magic bytes, independent of filename and of the
 * `Content-Type` the client claimed. `svg` is reported so the caller can refuse
 * it with an accurate message rather than a generic "unsupported".
 */
export function sniffImageFormat(buffer: Buffer): ImageContainer | 'svg' | null {
  if (buffer.length < 12) return null

  if (startsWith(buffer, [0xff, 0xd8, 0xff])) return 'jpeg'
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png'
  if (buffer.subarray(0, 3).toString('latin1') === 'GIF') return 'gif'
  if (
    buffer.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buffer.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'webp'
  }
  if (buffer.subarray(4, 8).toString('latin1') === 'ftyp') {
    return AVIF_BRANDS.has(buffer.subarray(8, 12).toString('latin1').toLowerCase()) ? 'avif' : null
  }

  // SVG has no magic number, so it is detected as markup. Only the head of the
  // file is examined: an `<svg>` element after a megabyte of text is not an SVG
  // any decoder here would accept anyway.
  // Decoded as latin1 so a UTF-8 BOM shows up as its raw bytes and can be
  // skipped without a second interpretation of the same input.
  const head = buffer
    .subarray(0, 1024)
    .toString('latin1')
    .replace(/^ï»¿/, '')
    .trimStart()
    .toLowerCase()
  if (head.startsWith('<svg')) return 'svg'
  if ((head.startsWith('<?xml') || head.startsWith('<!doctype')) && head.includes('<svg')) return 'svg'

  return null
}

// ---------------------------------------------------------------------------
// Processing
// ---------------------------------------------------------------------------

function unsupported(message: string, logDetail?: unknown): AppError {
  return new AppError('UNSUPPORTED_MEDIA_TYPE', message, { logDetail })
}

function tooLarge(message: string, logDetail?: unknown): AppError {
  return new AppError('PAYLOAD_TOO_LARGE', message, { logDetail })
}

/** Byte-size gate, applied before a single byte is handed to the decoder. */
export function assertImageBytesWithinLimit(byteSize: number, maxBytes?: number): void {
  const limit = Math.max(1, Math.min(maxBytes ?? Number.MAX_SAFE_INTEGER, getEnv().media.maxImageBytes))
  if (byteSize > limit) {
    throw tooLarge(`That image is larger than the ${Math.floor(limit / (1024 * 1024))} MB limit.`, {
      byteSize,
      limit,
    })
  }
}

/**
 * Refuse dimensions that would expand into an unreasonable amount of memory.
 * Called with the values from the file header, so a decompression bomb is
 * rejected while it is still a few dozen bytes on disk.
 */
export function assertSafePixelDimensions(width: number | undefined, height: number | undefined): asserts width is number {
  if (!Number.isInteger(width) || !Number.isInteger(height) || (width as number) < 1 || (height as number) < 1) {
    throw badRequest('That image reports no usable dimensions.', { width, height })
  }
  const w = width as number
  const h = height as number
  if (w > MAX_IMAGE_DIMENSION || h > MAX_IMAGE_DIMENSION) {
    throw tooLarge(`Images may not exceed ${MAX_IMAGE_DIMENSION} pixels on either edge.`, { width: w, height: h })
  }
  if (w * h > MAX_IMAGE_PIXELS) {
    throw tooLarge(`Images may not exceed ${Math.floor(MAX_IMAGE_PIXELS / 1_000_000)} megapixels.`, {
      width: w,
      height: h,
    })
  }
}

/**
 * Validate, normalise and re-encode an uploaded image.
 *
 * The returned buffers are the only bytes a caller should ever store: the
 * original is deliberately not part of the result, because keeping it would keep
 * the metadata this function exists to remove.
 */
export async function processImage(buffer: Buffer, options: ProcessImageOptions): Promise<ProcessImageResult> {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) {
    throw badRequest('No image data was uploaded.')
  }
  const spec = imagePurposeSpec(options.purpose)
  assertImageBytesWithinLimit(buffer.byteLength, options.maxBytes)

  const sniffed = sniffImageFormat(buffer)
  if (sniffed === 'svg') {
    throw unsupported('SVG images are not supported. Please upload a JPEG, PNG or WebP file.')
  }
  if (sniffed === null) {
    throw unsupported('That file is not an image we can process.')
  }

  // Header-only read: libvips parses the container without expanding pixels, so
  // the dimension guard below runs before any allocation the file could dictate.
  let probe: Metadata
  try {
    probe = await sharp(buffer, { limitInputPixels: false, animated: false }).metadata()
  } catch (error) {
    throw unsupported('That file is not an image we can process.', error)
  }

  const container = DECODER_FORMATS[probe.format ?? '']
  if (!container) {
    throw unsupported('That image format is not supported.', { format: probe.format })
  }
  // The decoder and the magic bytes must agree. A disagreement means the file is
  // polyglot — valid as two formats at once — which is a smuggling technique
  // rather than an honest upload.
  if (container !== sniffed) {
    throw unsupported('That image format is not supported.', { sniffed, decoded: probe.format })
  }
  assertSafePixelDimensions(probe.width, probe.height)

  const source: ImageSourceInfo = {
    container,
    width: probe.width as number,
    height: probe.height as number,
    byteSize: buffer.byteLength,
    hadMetadata: Boolean(probe.exif || probe.xmp || probe.iptc || probe.icc),
  }

  // `animated: false` keeps the first frame of a GIF/WebP: a still is what every
  // slot in the product renders, and it stops a short clip being uploaded as an
  // avatar. `.rotate()` bakes in the EXIF orientation before the metadata is
  // dropped, so stripping it cannot silently turn a photo on its side.
  const base = sharp(buffer, { limitInputPixels: MAX_IMAGE_PIXELS, animated: false, failOn: 'warning' }).rotate()

  const variants = await Promise.all([
    render(base, spec, 'primary'),
    render(base, spec, 'primary-jpeg'),
    render(base, spec, 'thumb'),
    render(base, spec, 'thumb-jpeg'),
  ]).catch((error: unknown) => {
    if (error instanceof AppError) throw error
    throw unsupported('That image could not be processed.', error)
  })

  const [primary, fallback, thumbnail, thumbnailFallback] = variants
  return { variants, primary, fallback, thumbnail, thumbnailFallback, source }
}

async function render(
  base: Sharp,
  spec: ImagePurposeSpec,
  variant: ImageVariantName,
): Promise<ImageVariant> {
  const isThumb = variant === 'thumb' || variant === 'thumb-jpeg'
  const isJpeg = variant === 'primary-jpeg' || variant === 'thumb-jpeg'

  let pipeline = base.clone().resize({
    width: isThumb ? spec.thumbWidth : spec.width,
    height: isThumb ? spec.thumbHeight : spec.height,
    fit: isThumb ? spec.thumbFit : spec.fit,
    // Upscaling invents detail and only inflates the bill; a small source stays
    // small and the UI renders it at its natural size.
    withoutEnlargement: true,
  })

  if (isJpeg) {
    // JPEG has no alpha channel. Compositing on white is explicit here so a
    // transparent PNG does not fall back to a black rectangle.
    pipeline = pipeline
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: spec.quality, mozjpeg: true, chromaSubsampling: '4:2:0' })
  } else {
    pipeline = pipeline.webp({ quality: spec.quality, effort: 4 })
  }

  // No `.withMetadata()` / `.keepExif()` anywhere in this file: sharp drops
  // EXIF, XMP, IPTC and ICC unless asked to keep them, and that default is the
  // privacy guarantee this module makes.
  const { data, info } = await pipeline.toBuffer({ resolveWithObject: true })

  return {
    buffer: data,
    width: info.width,
    height: info.height,
    mimeType: isJpeg ? JPEG_MIME_TYPE : WEBP_MIME_TYPE,
    byteSize: data.byteLength,
    variant,
  }
}

/** File extension for a processed variant, for building storage keys. */
export function extensionForVariant(variant: ImageVariantName): 'webp' | 'jpg' {
  return variant === 'primary-jpeg' || variant === 'thumb-jpeg' ? 'jpg' : 'webp'
}
