import 'server-only'
import { Prisma, type AssetPurpose } from '@/generated/prisma'
import type { AuthContext } from '@/lib/auth'
import { db, type DbClient } from '@/lib/db'
import { AppError, badRequest, unauthenticated } from '@/lib/errors'
import { sniffImageFormat } from '@/lib/images'
import { getStorage } from '@/lib/storage'
import { boundedUploadBody, peekUploadBody } from '@/lib/upload-body'
import { createAsset, maxUploadBytesFor, type UploadedAsset } from './asset-service'
import { withTransaction } from './auth-service'

export const STREAM_UPLOAD_PURPOSES = ['AUDIO_MASTER', 'AUDIO_STEM', 'PROJECT_FILE', 'DELIVERABLE', 'DISPUTE_EVIDENCE', 'RIGHTS_DOCUMENT', 'MESSAGE_ATTACHMENT', 'OTHER'] as const

export function streamedUploadMimeType(prefix: Buffer, purpose: AssetPurpose): string {
  if (sniffImageFormat(prefix) === 'svg') throw new AppError('UNSUPPORTED_MEDIA_TYPE', 'SVG files are not supported.')
  if (purpose !== 'AUDIO_MASTER' && purpose !== 'AUDIO_STEM') return 'application/octet-stream'
  if (['RIFF', 'RIFX', 'RF64'].includes(prefix.subarray(0, 4).toString()) && prefix.subarray(8, 12).toString() === 'WAVE') return 'audio/wav'
  if (prefix.subarray(0, 4).toString() === 'FORM' && ['AIFF', 'AIFC'].includes(prefix.subarray(8, 12).toString())) return 'audio/aiff'
  if (prefix.subarray(0, 4).toString() === 'fLaC') return 'audio/flac'
  if (prefix.subarray(0, 3).toString() === 'ID3' || (prefix[0] === 0xff && (prefix[1] & 0xe0) === 0xe0)) return 'audio/mpeg'
  if (prefix.subarray(0, 4).toString() === 'OggS') return 'audio/ogg'
  if (prefix.subarray(4, 8).toString() === 'ftyp') return 'audio/mp4'
  throw new AppError('UNSUPPORTED_MEDIA_TYPE', 'Choose a WAV, AIFF, MP3, FLAC, OGG or M4A audio file. The worker validates the complete audio before publishing a preview.')
}

export async function streamAssetUpload(auth: AuthContext, request: Request,
  input: { purpose: typeof STREAM_UPLOAD_PURPOSES[number]; filename: string; visibility: 'PRIVATE' | 'RESTRICTED'; byteSize: number },
  client: DbClient = db): Promise<UploadedAsset> {
  if (!Number.isSafeInteger(input.byteSize) || input.byteSize <= 0) throw badRequest('That upload is empty.')
  if (input.byteSize > maxUploadBytesFor(input.purpose)) throw new AppError('PAYLOAD_TOO_LARGE', 'That file exceeds the upload limit.')
  const storage = getStorage()
  if (!storage.putStream) throw new AppError('INTERNAL', 'Streaming uploads are temporarily unavailable.')
  const peeked = await peekUploadBody(boundedUploadBody(request, input.byteSize))
  let assetId: string | null = null; let key: string | null = null; let committed = false
  try {
    const type = streamedUploadMimeType(peeked.prefix, input.purpose)
    const created = await createAsset(auth.user, { ...input, originalName: input.filename, mimeType: type, sha256: '0'.repeat(64) }, client)
    assetId = created.asset.id; key = created.storageKey
    const stored = await storage.putStream(key, peeked.body, { byteSize: input.byteSize, signal: request.signal, contentType: type,
      cacheControl: 'private, no-store', downloadFilename: created.asset.originalName ?? undefined })
    const stat = await storage.stat(key)
    if (!stat || stat.byteSize !== input.byteSize || stored.byteSize !== input.byteSize) throw new Error('Stored upload could not be verified.')
    request.signal.throwIfAborted()
    const asset = await withTransaction(client, async tx => {
      // A fresh shared authority lock covers READY finalization. Logout/reset
      // cannot commit between this check and the private row update.
      const users = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT "id" FROM "User" WHERE "id" = ${auth.user.id}
        AND "deletedAt" IS NULL AND "status" NOT IN ('SUSPENDED','DEACTIVATED') FOR SHARE`)
      if (!users.length) throw unauthenticated()
      const sessions = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT "id" FROM "Session" WHERE "id" = ${auth.sessionId}
        AND "userId" = ${auth.user.id} AND "revokedAt" IS NULL AND "expiresAt" > CURRENT_TIMESTAMP FOR SHARE`)
      if (!sessions.length) throw unauthenticated()
      request.signal.throwIfAborted()
      return tx.asset.update({ where: { id: assetId!, ownerId: auth.user.id, status: 'UPLOADING' }, data: { status: 'READY', sha256: stored.sha256 } })
    })
    committed = true
    return { asset, variants: [], storageKey: key }
  } catch (error) {
    void peeked.body.cancel(error).catch(() => undefined)
    if (!committed) {
      // A failed commit acknowledgement does not prove rollback. This CAS
      // waits for an in-flight finalizer and can only claim our nonready row.
      // Preserve bytes when READY won or database authority is unavailable;
      // delayed reconciliation is safer than deleting an accepted asset.
      if (assetId && key) {
        const failed = await client.asset.updateMany({
          where: { id: assetId, ownerId: auth.user.id, storageKey: key,
            storageBucket: storage.bucket, status: 'UPLOADING' },
          // Only a confirmed failed reservation opts into later cleanup.
          // Active/uncertain uploads must never be claimed by an age-only job.
          data: { status: 'FAILED', metadata: { temporary: true } },
        }).catch(() => null)
        if (failed?.count === 1) await storage.delete(key).catch(() => undefined)
      }
    }
    throw error
  }
}
