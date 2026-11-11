import 'server-only'
import type { Asset, AssetPurpose, AssetStatus, AssetVisibility, DownloadGrant } from '../../generated/prisma'
import type { SessionUser } from '../../lib/auth'
import { randomToken, sha256Base64Url, sha256Hex } from '../../lib/crypto'
import { db, Prisma, type DbClient } from '../../lib/db'
import { getEnv } from '../../lib/env'
import { AppError, badRequest, notFound, preconditionFailed } from '../../lib/errors'
import { privateMediaUrl } from '../../lib/private-media'
import { processMotion } from '../../lib/motion'
import {
  extensionForVariant,
  isImagePurpose,
  processImage,
  sniffImageFormat,
  type ImageVariant,
} from '../../lib/images'
import {
  assertSafeStorageKey,
  clampSignedUrlSeconds,
  getStorage,
  sanitiseFilename,
  storageKeyFor,
  type PutOptions,
} from '../../lib/storage'

/**
 * Assets: the single door between uploaded bytes and the rest of the product.
 *
 * Two rules shape everything below.
 *
 * **Visibility is enforced in the query, not after it.** `getAssetForViewer`
 * builds a predicate that cannot match an asset the viewer may not have, and a
 * miss is a 404 — telling someone that a private file exists but is not theirs
 * is already a disclosure.
 *
 * **A signed URL is never the authority.** Private bytes are reachable only by
 * redeeming a `DownloadGrant`, which is expiry-bound, use-counted and revocable.
 * The URL it returns is short-lived; the row is what can be switched off.
 */

// ---------------------------------------------------------------------------
// Shared shapes
// ---------------------------------------------------------------------------

/**
 * Attribution for stock and demo media. Recorded on the asset so the credit
 * travels with the file instead of living in a side-car the UI never reads.
 */
export interface AssetProvenance {
  sourceType?: string | null
  sourceUrl?: string | null
  sourceAuthor?: string | null
  licenceNote?: string | null
}

export interface CreateAssetInput {
  purpose: AssetPurpose
  visibility: AssetVisibility
  mimeType: string
  byteSize: number
  /** Hex SHA-256 of the bytes that will occupy the key. */
  sha256: string
  originalName?: string | null
  source?: AssetProvenance
  /** Defaults to UPLOADING: the row is written before the bytes arrive. */
  status?: AssetStatus
  /** Supply only to adopt a key that was already reserved; otherwise generated. */
  storageKey?: string
  storageBucket?: string
  width?: number | null
  height?: number | null
  durationSeconds?: number | null
  metadata?: Prisma.InputJsonObject
}

export interface CreatedAsset {
  asset: Asset
  storageKey: string
}

export interface UploadAssetInput {
  buffer: Buffer
  filename?: string | null
  purpose: AssetPurpose
  visibility: AssetVisibility
  source?: AssetProvenance
  /**
   * Advisory only, and ignored for anything we can identify ourselves. Image
   * bytes always get the MIME type their decoder reports.
   */
  mimeType?: string | null
}

export interface UploadedAsset {
  /** The canonical asset: for images, the processed WebP rendition. */
  asset: Asset
  /** Derived renditions (JPEG fallback, thumbnails). Empty for non-images. */
  variants: Asset[]
  storageKey: string
}

export interface IssueDownloadGrantInput {
  assetId: string
  /** Why this download is allowed. Written to the access log on every use. */
  reason: string
  /** Recipient. Defaults to the actor; a different user requires ownership. */
  userId?: string
  licenceId?: string | null
  projectId?: string | null
  maxUses?: number
  ttlSeconds?: number
}

export interface IssuedDownloadGrant {
  grant: DownloadGrant
  /**
   * The only time the raw token exists. Only its hash is stored, so a database
   * dump cannot be replayed as live download links.
   */
  token: string
  expiresAt: Date
}

export interface RedeemDownloadGrantOptions {
  /** Verified existing website session; tokens alone never authorize private bytes. */
  userId: string
  sessionId: string
  sessionExpiresAt: Date
  expiresInSeconds?: number
  now?: Date
}

export interface RedeemedDownload {
  url: string
  asset: Asset
  grantId: string
  remainingUses: number
  expiresInSeconds: number
}

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

export const MIN_GRANT_TTL_SECONDS = 60
export const MAX_GRANT_TTL_SECONDS = 30 * 24 * 60 * 60
export const DEFAULT_GRANT_TTL_SECONDS = 24 * 60 * 60
export const MAX_GRANT_USES = 50
export const DEFAULT_GRANT_USES = 5
export const MAX_REASON_LENGTH = 200

const AUDIO_PURPOSES: ReadonlySet<string> = new Set(['AUDIO_MASTER', 'AUDIO_PREVIEW', 'AUDIO_STEM'])

/**
 * Purposes whose contents are somebody's paid work or somebody's evidence.
 * Marking one PUBLIC would hand out a master or a dispute exhibit to the open
 * internet, so the visibility is refused rather than trusted from the caller.
 */
const NEVER_PUBLIC_PURPOSES: ReadonlySet<string> = new Set([
  'AUDIO_MASTER',
  'AUDIO_STEM',
  'PROJECT_FILE',
  'DELIVERABLE',
  'DISPUTE_EVIDENCE',
  'RIGHTS_DOCUMENT',
  'LICENCE_PDF',
  'MESSAGE_ATTACHMENT',
])

/** Deleting these would destroy the record of an executed agreement. */
const UNDELETABLE_PURPOSES: ReadonlySet<string> = new Set(['LICENCE_PDF', 'RIGHTS_DOCUMENT'])

const MIME_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/i
const SHA256_HEX = /^[a-f0-9]{64}$/i

export function maxUploadBytesFor(purpose: AssetPurpose): number {
  const { media } = getEnv()
  // An animated cover is a short loop, not a film. Without its own ceiling it
  // would fall through to the audio limit and accept a 200 MB upload for a
  // three-second hover effect. Four times the still-image limit is enough for a
  // GIF or a few seconds of video and no more.
  if (purpose === 'TRACK_MOTION') return media.maxImageBytes * 4
  if (isImagePurpose(purpose)) return media.maxImageBytes
  if (AUDIO_PURPOSES.has(purpose)) return media.maxAudioBytes
  // Session files and deliverables are the same order of magnitude as audio, so
  // they share its ceiling rather than getting an unbounded one.
  return media.maxAudioBytes
}

// ---------------------------------------------------------------------------
// createAsset
// ---------------------------------------------------------------------------

export async function createAsset(
  actor: SessionUser,
  input: CreateAssetInput,
  client: DbClient = db,
): Promise<CreatedAsset> {
  const visibility = assertVisibilityAllowed(input.purpose, input.visibility)
  const mimeType = assertMimeType(input.mimeType)
  const byteSize = assertByteSize(input.byteSize, input.purpose)

  if (typeof input.sha256 !== 'string' || !SHA256_HEX.test(input.sha256)) {
    throw badRequest('That upload has no valid checksum.')
  }

  const originalName = input.originalName ? sanitiseFilename(input.originalName) : null
  const storageKey = input.storageKey ?? storageKeyFor(input.purpose, actor.id, originalName)
  assertSafeStorageKey(storageKey)

  const asset = await client.asset
    .create({
      data: {
        ownerId: actor.id,
        purpose: input.purpose,
        visibility,
        status: input.status ?? 'UPLOADING',
        storageKey,
        storageBucket: input.storageBucket ?? getStorage().bucket,
        mimeType,
        byteSize,
        sha256: input.sha256.toLowerCase(),
        originalName,
        width: input.width ?? null,
        height: input.height ?? null,
        durationSeconds: input.durationSeconds ?? null,
        ...provenanceData(input.source),
        ...(input.metadata ? { metadata: input.metadata } : {}),
      },
    })
    .catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new AppError('CONFLICT', 'An asset already exists at that storage location.', { logDetail: error })
      }
      throw error
    })

  return { asset, storageKey }
}

// ---------------------------------------------------------------------------
// uploadAsset
// ---------------------------------------------------------------------------

/**
 * Take bytes all the way to a READY asset: validate, process, store, record.
 *
 * For image purposes the *original bytes are not kept*. Storing them would keep
 * the EXIF that `processImage` exists to strip, so the processed WebP becomes
 * the canonical asset and the JPEG fallback and thumbnails hang off it as
 * derived rows.
 */
export async function uploadAsset(
  actor: SessionUser,
  input: UploadAssetInput,
  client: DbClient = db,
): Promise<UploadedAsset> {
  const { buffer, purpose } = input
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) {
    throw badRequest('No file was uploaded.')
  }
  const visibility = assertVisibilityAllowed(purpose, input.visibility)
  assertByteSize(buffer.byteLength, purpose)

  const originalName = input.filename ? sanitiseFilename(input.filename) : null
  const storage = getStorage()
  const provenance = provenanceData(input.source)

  const objects: Array<{
    key: string
    body: Buffer
    mimeType: string
    variant: ImageVariant['variant'] | null
    width: number | null
    height: number | null
    sha256: string
  }> = []

  if (purpose === 'TRACK_MOTION') {
    // Animated covers get their own pipeline: the still-image one reads only
    // the first frame, so putting a GIF through it would silently discard the
    // animation and store a single frame.
    const processed = await processMotion(buffer, maxUploadBytesFor(purpose))
    const stem = filenameStem(originalName)
    objects.push({
      key: storageKeyFor(purpose, actor.id, `${stem}-motion.${processed.primary.extension}`),
      body: processed.primary.body,
      mimeType: processed.primary.mimeType,
      variant: 'primary',
      width: processed.width,
      height: processed.height,
      sha256: sha256Hex(processed.primary.body),
    })
    objects.push({
      key: storageKeyFor(purpose, actor.id, `${stem}-poster.${processed.poster.extension}`),
      body: processed.poster.body,
      mimeType: processed.poster.mimeType,
      variant: 'thumb',
      width: processed.width,
      height: processed.height,
      sha256: sha256Hex(processed.poster.body),
    })
  } else if (isImagePurpose(purpose)) {
    const processed = await processImage(buffer, { purpose })
    const stem = filenameStem(originalName)
    for (const variant of processed.variants) {
      objects.push({
        key: storageKeyFor(purpose, actor.id, `${stem}-${variant.variant}.${extensionForVariant(variant.variant)}`),
        body: variant.buffer,
        mimeType: variant.mimeType,
        variant: variant.variant,
        width: variant.width,
        height: variant.height,
        sha256: sha256Hex(variant.buffer),
      })
    }
  } else {
    objects.push({
      key: storageKeyFor(purpose, actor.id, originalName),
      body: buffer,
      mimeType: mimeTypeForOpaqueUpload(buffer, input.mimeType),
      variant: null,
      width: null,
      height: null,
      sha256: sha256Hex(buffer),
    })
  }

  const putOptions: PutOptions = {
    // Private objects must not be cached by any intermediary; public ones are
    // immutable because the key carries a random component per upload.
    cacheControl: visibility === 'PUBLIC' ? 'public, max-age=31536000, immutable' : 'private, no-store',
    ...(originalName ? { downloadFilename: originalName } : {}),
  }

  const written: string[] = []
  let finalizationStarted = false
  try {
    for (const object of objects) {
      // Before database finalization begins, even a lost PUT response cannot
      // have produced a READY row. Track attempted keys for safe cleanup.
      written.push(object.key)
      await storage.put(object.key, object.body, { ...putOptions, contentType: object.mimeType })
    }

    const [canonical, ...derived] = objects
    finalizationStarted = true
    const rows = await runInTransaction(client, async (tx) => {
      const asset = await tx.asset.create({
        data: {
          ownerId: actor.id,
          purpose,
          visibility,
          status: 'READY',
          storageKey: canonical.key,
          storageBucket: storage.bucket,
          mimeType: canonical.mimeType,
          byteSize: canonical.body.byteLength,
          sha256: canonical.sha256,
          originalName,
          width: canonical.width,
          height: canonical.height,
          ...provenance,
          ...(canonical.variant ? { metadata: { variant: canonical.variant } } : {}),
        },
      })

      const variants: Asset[] = []
      for (const object of derived) {
        variants.push(
          await tx.asset.create({
            data: {
              ownerId: actor.id,
              purpose,
              visibility,
              status: 'READY',
              storageKey: object.key,
              storageBucket: storage.bucket,
              mimeType: object.mimeType,
              byteSize: object.body.byteLength,
              sha256: object.sha256,
              originalName,
              width: object.width,
              height: object.height,
              ...provenance,
              metadata: { variant: object.variant, derivedFromAssetId: asset.id },
            },
          }),
        )
      }

      return { asset, variants }
    })

    return { asset: rows.asset, variants: rows.variants, storageKey: canonical.key }
  } catch (error) {
    // A transaction error can be a lost COMMIT acknowledgement. Preserve
    // potentially accepted originals/renditions once finalization begins;
    // manual orphan reconciliation must establish absence before deletion.
    if (!finalizationStarted) {
      await Promise.all(written.map((key) => storage.delete(key).catch(() => undefined)))
    }
    throw error
  }
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/**
 * Resolve an asset for a viewer, or 404.
 *
 * Each visibility becomes a branch of one `OR`, so the database never returns a
 * row the viewer is not entitled to and there is no place for a later `if` to
 * forget a case. A `RESTRICTED` asset is readable while an unexpired, unrevoked
 * grant exists — the remaining use count is deliberately not part of this
 * predicate, because exhausting a grant should stop downloads, not make the
 * asset appear to vanish from a page that lists it.
 */
export async function getAssetForViewer(
  viewer: SessionUser | null,
  assetId: string,
  client: DbClient = db,
): Promise<Asset> {
  if (typeof assetId !== 'string' || assetId === '') throw notFound('Asset not found.')

  const or: Prisma.AssetWhereInput[] = [{ visibility: 'PUBLIC', status: 'READY' }]
  if (viewer) {
    or.push({ visibility: 'AUTHENTICATED', status: 'READY' })
    // The owner sees their own asset in any state, including a quarantined one —
    // otherwise a moderated upload silently disappears from their dashboard.
    or.push({ ownerId: viewer.id })
    or.push({
      visibility: 'RESTRICTED',
      status: 'READY',
      downloadGrants: { some: { userId: viewer.id, revokedAt: null, expiresAt: { gt: new Date() } } },
    })
  }

  const asset = await client.asset.findFirst({ where: { id: assetId, OR: or } })
  if (!asset) throw notFound('Asset not found.')
  return asset
}

/**
 * A display URL for a public asset.
 *
 * Still a signed URL: the bucket is private in every environment, which is what
 * keeps an enumerated key from being a data breach. Public assets simply get the
 * longest lifetime the storage layer permits.
 */
export async function publicAssetUrl(
  asset: Pick<Asset, 'visibility' | 'status' | 'storageKey'>,
  options: { expiresInSeconds?: number } = {},
): Promise<string> {
  if (asset.visibility !== 'PUBLIC' || asset.status !== 'READY') {
    throw badRequest('That asset is not public.', { visibility: asset.visibility, status: asset.status })
  }
  return getStorage().signedDownloadUrl(asset.storageKey, {
    expiresInSeconds: clampSignedUrlSeconds(options.expiresInSeconds ?? Number.MAX_SAFE_INTEGER),
  })
}

// ---------------------------------------------------------------------------
// Download grants
// ---------------------------------------------------------------------------

export async function issueDownloadGrant(
  actor: SessionUser,
  input: IssueDownloadGrantInput,
  client: DbClient = db,
): Promise<IssuedDownloadGrant> {
  const recipientId = input.userId ?? actor.id

  if (recipientId === actor.id) {
    // Self-issue is only ever a re-packaging of access the actor already has.
    const asset = await getAssetForViewer(actor, input.assetId, client)
    // A use-limited entitlement cannot mint itself a fresh unlimited lifetime.
    if (asset.ownerId !== actor.id && asset.visibility !== 'PUBLIC' && asset.visibility !== 'AUTHENTICATED') {
      throw notFound('Asset not found.')
    }
  } else {
    // Issuing to someone else is giving away your own file, so it takes
    // ownership — never mere read access.
    const owned = await client.asset.findFirst({
      where: { id: input.assetId, ownerId: actor.id },
      select: { id: true },
    })
    if (!owned) throw notFound('Asset not found.')
  }

  return createGrant(input, recipientId, client)
}

/**
 * Issue a grant on behalf of an entitlement the caller has already proven —
 * a paid licence, an accepted deliverable, a dispute the recipient is party to.
 *
 * There is no actor here on purpose: the buyer of a licence is not the owner of
 * the master and has no prior access to it, so `issueDownloadGrant` would
 * correctly refuse. Only call this from a service that has just established the
 * entitlement in the same transaction, never straight from a route handler.
 */
export async function issueSystemDownloadGrant(
  input: IssueDownloadGrantInput & { userId: string },
  client: DbClient = db,
): Promise<IssuedDownloadGrant> {
  if (typeof input.userId !== 'string' || input.userId === '') {
    throw badRequest('A download grant needs a recipient.')
  }
  return createGrant(input, input.userId, client)
}

async function createGrant(
  input: IssueDownloadGrantInput,
  recipientId: string,
  client: DbClient,
): Promise<IssuedDownloadGrant> {
  const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, MAX_REASON_LENGTH) : ''
  if (reason === '') throw badRequest('A download grant needs a reason.')

  const asset = await client.asset.findUnique({
    where: { id: input.assetId },
    select: { id: true, status: true },
  })
  if (!asset) throw notFound('Asset not found.')
  if (asset.status !== 'READY') {
    throw preconditionFailed('That file is not available for download yet.')
  }

  const maxUses = clampInt(input.maxUses ?? DEFAULT_GRANT_USES, 1, MAX_GRANT_USES)
  const ttlSeconds = clampInt(input.ttlSeconds ?? DEFAULT_GRANT_TTL_SECONDS, MIN_GRANT_TTL_SECONDS, MAX_GRANT_TTL_SECONDS)
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000)

  const token = randomToken(32)

  const grant = await runInTransaction(client, async (tx) => {
    const created = await tx.downloadGrant.create({
      data: {
        assetId: asset.id,
        userId: recipientId,
        reason,
        licenceId: input.licenceId ?? null,
        projectId: input.projectId ?? null,
        tokenHash: sha256Base64Url(token),
        maxUses,
        expiresAt,
      },
    })
    await tx.assetAccessLog.create({
      data: { assetId: asset.id, userId: recipientId, action: 'GRANT_ISSUED', reason },
    })
    return created
  })

  return { grant, token, expiresAt }
}

/**
 * Spend one use of a grant and hand back a short-lived signed URL.
 *
 * The use count is claimed with a conditional `updateMany` inside a transaction
 * rather than a read-then-write: two redemptions racing on the last remaining
 * use both see `useCount = maxUses - 1`, and Postgres re-evaluates the predicate
 * after taking the row lock, so exactly one of them updates a row.
 */
export async function redeemDownloadGrant(
  token: string,
  options: RedeemDownloadGrantOptions,
  client: DbClient = db,
): Promise<RedeemedDownload> {
  if (typeof token !== 'string' || token.length < 16) {
    throw notFound('That download link is not valid.')
  }
  const now = options.now ?? new Date()

  const claimed = await runInTransaction(client, async (tx) => {
    const grant = await tx.downloadGrant.findUnique({
      where: { tokenHash: sha256Base64Url(token) },
      include: { asset: true },
    })
    // An unknown token and a token for a deleted asset are the same 404: a
    // stranger holding a link learns nothing about what it once pointed at.
    if (!grant || grant.userId !== options.userId || !options.sessionId
      || options.sessionExpiresAt.getTime() <= now.getTime()) throw notFound('That download link is not valid.')
    if (grant.revokedAt) throw gone('That download link has been revoked.')
    if (grant.expiresAt.getTime() <= now.getTime()) throw gone('That download link has expired.')
    if (grant.useCount >= grant.maxUses) throw gone('That download link has already been used the maximum number of times.')
    if (grant.asset.status !== 'READY') throw gone('That file is no longer available.')

    const update = await tx.downloadGrant.updateMany({
      where: {
        id: grant.id,
        revokedAt: null,
        expiresAt: { gt: now },
        useCount: { lt: grant.maxUses },
      },
      data: { useCount: { increment: 1 } },
    })
    if (update.count !== 1) {
      throw gone('That download link has already been used the maximum number of times.')
    }

    await tx.assetAccessLog.create({
      data: { assetId: grant.assetId, userId: grant.userId, action: 'DOWNLOAD', reason: grant.reason },
    })

    const updated = await tx.downloadGrant.findUnique({ where: { id: grant.id } })
    if (!updated) throw notFound('That download link is not valid.')
    return { asset: grant.asset, grantId: grant.id, use: updated.useCount,
      expiresAt: grant.expiresAt, remainingUses: grant.maxUses - updated.useCount }
  })

  // One redeemed transfer includes its Range requests. The app rechecks the
  // bound session and grant; no private storage bearer URL is issued.
  const expiresInSeconds = clampSignedUrlSeconds(options.expiresInSeconds)
  const url = privateMediaUrl({
    v: 1, assetId: claimed.asset.id, userId: options.userId, sessionId: options.sessionId,
    grantId: claimed.grantId, use: claimed.use,
    expiresAt: Math.min(now.getTime() + expiresInSeconds * 1000, claimed.expiresAt.getTime(), options.sessionExpiresAt.getTime()),
  })

  return { url, asset: claimed.asset, grantId: claimed.grantId, remainingUses: claimed.remainingUses, expiresInSeconds }
}

/**
 * Revoke a grant. Either side may pull it: the owner because they changed their
 * mind or the link leaked, the recipient because it was theirs to hold.
 */
export async function revokeDownloadGrant(
  actor: SessionUser,
  grantId: string,
  client: DbClient = db,
): Promise<void> {
  const result = await client.downloadGrant.updateMany({
    where: {
      id: grantId,
      revokedAt: null,
      OR: [{ userId: actor.id }, { asset: { ownerId: actor.id } }],
    },
    data: { revokedAt: new Date() },
  })
  if (result.count === 0) throw notFound('Download grant not found.')
}

// ---------------------------------------------------------------------------
// Deletion
// ---------------------------------------------------------------------------

/**
 * Delete an asset and its derived renditions. Ownership is part of the lookup,
 * so this can never reach someone else's row, and the bytes are removed only
 * after the rows are gone — an aborted transaction must not leave a live asset
 * pointing at deleted storage.
 */
export async function deleteAsset(
  actor: SessionUser,
  assetId: string,
  client: DbClient = db,
): Promise<{ assetIds: string[] }> {
  const asset = await client.asset.findFirst({
    where: { id: assetId, ownerId: actor.id },
    select: { id: true, purpose: true, storageKey: true },
  })
  if (!asset) throw notFound('Asset not found.')

  if (UNDELETABLE_PURPOSES.has(asset.purpose)) {
    throw preconditionFailed('Contractual documents cannot be deleted.')
  }

  const derived = await client.asset.findMany({
    where: { ownerId: actor.id, metadata: { path: ['derivedFromAssetId'], equals: asset.id } },
    select: { id: true, storageKey: true },
  })

  const targets = [asset, ...derived]
  await runInTransaction(client, async (tx) => {
    await tx.asset.deleteMany({ where: { id: { in: targets.map((row) => row.id) }, ownerId: actor.id } })
  })

  const storage = getStorage()
  await Promise.all(targets.map((row) => storage.delete(row.storageKey).catch(() => undefined)))

  return { assetIds: targets.map((row) => row.id) }
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

function gone(message: string): AppError {
  return new AppError('GONE', message)
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, Math.floor(value)))
}

function assertVisibilityAllowed(purpose: AssetPurpose, visibility: AssetVisibility): AssetVisibility {
  if (visibility === 'PUBLIC' && NEVER_PUBLIC_PURPOSES.has(purpose)) {
    throw badRequest('Files of that kind cannot be made public.', { purpose })
  }
  return visibility
}

function assertMimeType(mimeType: string): string {
  if (typeof mimeType !== 'string' || !MIME_TYPE.test(mimeType)) {
    throw new AppError('UNSUPPORTED_MEDIA_TYPE', 'That file type is not supported.', { logDetail: { mimeType } })
  }
  return mimeType.toLowerCase()
}

function assertByteSize(byteSize: number, purpose: AssetPurpose): number {
  if (!Number.isInteger(byteSize) || byteSize <= 0) {
    throw badRequest('That upload is empty.')
  }
  const limit = maxUploadBytesFor(purpose)
  if (byteSize > limit) {
    throw new AppError('PAYLOAD_TOO_LARGE', `That file is larger than the ${Math.floor(limit / (1024 * 1024))} MB limit.`, {
      logDetail: { byteSize, limit },
    })
  }
  return byteSize
}

/**
 * MIME type for bytes we do not re-encode. The client's claim is the last
 * resort: if the bytes identify themselves, that wins, and SVG is refused
 * wherever it appears because it executes script in a browser tab.
 */
function mimeTypeForOpaqueUpload(buffer: Buffer, claimed: string | null | undefined): string {
  const sniffed = sniffImageFormat(buffer)
  if (sniffed === 'svg') {
    throw new AppError('UNSUPPORTED_MEDIA_TYPE', 'SVG files are not supported.')
  }
  if (sniffed) return `image/${sniffed}`
  return claimed ? assertMimeType(claimed) : 'application/octet-stream'
}

function filenameStem(originalName: string | null): string {
  if (!originalName) return 'image'
  const dot = originalName.lastIndexOf('.')
  const stem = dot > 0 ? originalName.slice(0, dot) : originalName
  return stem === '' ? 'image' : stem
}

function provenanceData(source: AssetProvenance | undefined): {
  sourceType: string | null
  sourceUrl: string | null
  sourceAuthor: string | null
  licenceNote: string | null
} {
  if (!source) {
    return { sourceType: null, sourceUrl: null, sourceAuthor: null, licenceNote: null }
  }
  return {
    sourceType: trimOrNull(source.sourceType, 64),
    // Attribution links are rendered on public pages, so anything that is not a
    // plain web address is dropped rather than stored for a template to trust.
    sourceUrl: httpUrlOrNull(source.sourceUrl),
    sourceAuthor: trimOrNull(source.sourceAuthor, 200),
    licenceNote: trimOrNull(source.licenceNote, 500),
  }
}

function trimOrNull(value: string | null | undefined, max: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().slice(0, max)
  return trimmed === '' ? null : trimmed
}

function httpUrlOrNull(value: string | null | undefined): string | null {
  const trimmed = trimOrNull(value, 2048)
  if (!trimmed) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw badRequest('That source URL is not a valid web address.')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw badRequest('That source URL is not a valid web address.')
  }
  return parsed.toString()
}

/**
 * Run `fn` in a transaction, or inline when the caller already handed us one —
 * Prisma has no nested transactions, and a service must compose inside its
 * caller's unit of work.
 */
function runInTransaction<T>(client: DbClient, fn: (tx: DbClient) => Promise<T>): Promise<T> {
  return '$transaction' in client ? client.$transaction((tx) => fn(tx)) : fn(client)
}
