import { route } from '@/lib/api'
import { getAuth, getWebsiteSession } from '@/lib/auth'
import { db } from '@/lib/db'
import { notFound } from '@/lib/errors'
import { mediaResponse } from '@/lib/media-response'
import { readMediaTicket } from '@/lib/private-media'
import { getStorage } from '@/lib/storage'
import { getAssetForViewer } from '@/server/services/asset-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Byte authority differs from listing visibility. A restricted recipient
 * redeems one transfer; subsequent seeks do not spend additional grant uses. */
const serve = route<{ id: string }>(async (request, { params }) => {
  const { id } = await params
  const auth = await getAuth()
  const url = new URL(request.url)
  const rawTicket = url.searchParams.get('transfer')
  const ticket = rawTicket ? readMediaTicket(rawTicket, id) : null
  if (ticket && (!auth || ticket.userId !== auth.user.id || ticket.sessionId !== auth.sessionId)) {
    throw notFound('File not found.')
  }
  const grant = ticket ? await db.downloadGrant.findUnique({ where: { id: ticket.grantId }, include: { asset: true } }) : null
  const asset = ticket ? grant?.asset : await getAssetForViewer(auth?.user ?? null, id)
  const driver = getStorage()
  if (!asset || asset.id !== id || asset.status !== 'READY' || asset.storageBucket !== driver.bucket) throw notFound('File not found.')
  if (!ticket && asset.visibility !== 'PUBLIC' && asset.ownerId !== auth?.user.id && asset.visibility !== 'AUTHENTICATED') {
    throw notFound('File not found.')
  }
  if (ticket && (!grant || grant.assetId !== id || grant.userId !== auth!.user.id || grant.revokedAt
    || grant.expiresAt.getTime() <= Date.now() || grant.useCount < ticket.use || ticket.use > grant.maxUses)) {
    throw notFound('File not found.')
  }
  let checkedAt = 0
  const authorize = asset.visibility === 'PUBLIC' && !ticket ? undefined : async () => {
    if (!auth || (ticket && ticket.expiresAt <= Date.now())) throw notFound('File not found.')
    if (Date.now() - checkedAt < 1000) return
    if (!await getWebsiteSession(auth.user.id, auth.sessionId)) throw notFound('File not found.')
    if (ticket) {
      const current = await db.downloadGrant.findUnique({ where: { id: ticket.grantId }, include: { asset: true } })
      if (!current || current.userId !== auth.user.id || current.assetId !== id || current.revokedAt
        || current.expiresAt.getTime() <= Date.now() || current.useCount < ticket.use || current.maxUses < ticket.use
        || current.asset.status !== 'READY') throw notFound('File not found.')
    }
    checkedAt = Date.now()
  }
  await authorize?.()
  return mediaResponse(request, { driver, key: asset.storageKey, mimeType: asset.mimeType,
    sha256: asset.sha256, filename: asset.originalName, download: url.searchParams.get('download') === '1', authorize })
})
export const GET = serve
export const HEAD = serve
