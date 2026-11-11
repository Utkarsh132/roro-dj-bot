import { route } from '@/lib/api'
import { db } from '@/lib/db'
import { getEnv } from '@/lib/env'
import { notFound } from '@/lib/errors'
import { mediaResponse } from '@/lib/media-response'
import { createLocalDriver, verifyLocalStorageSignature } from '@/lib/storage'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** Legacy storage URLs serve public artwork/previews only. Private files use
 * /api/assets/:id with current website session and entitlement verification. */
const serve = route(async (request) => {
  const env = getEnv()
  const url = new URL(request.url)
  const bucket = url.searchParams.get('bucket') ?? ''
  const key = url.searchParams.get('key') ?? ''
  if (env.storage.driver !== 'local' || bucket !== env.storage.bucket || !verifyLocalStorageSignature({
    operation: 'download', bucket, key,
    expiresAt: Number(url.searchParams.get('expires') ?? ''), signature: url.searchParams.get('signature') ?? '',
  })) throw notFound('File not found.')
  const asset = await db.asset.findUnique({ where: { storageKey: key } })
  if (!asset || asset.storageBucket !== bucket || asset.status !== 'READY' || asset.visibility !== 'PUBLIC') {
    throw notFound('File not found.')
  }
  return mediaResponse(request, { driver: createLocalDriver(), key, mimeType: asset.mimeType,
    sha256: asset.sha256, filename: asset.originalName, download: !!url.searchParams.get('filename') })
})
export const GET = serve
export const HEAD = serve
