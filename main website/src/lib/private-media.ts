import 'server-only'
import { hmac, safeEqual } from './crypto'
import { notFound } from './errors'

/** A consumed grant's short-lived transfer, bound to one existing website session.
 * Range requests reuse this transfer without spending another grant use. Every
 * request still checks the current session, asset and grant in the database. */
export interface MediaTicket {
  v: 1
  assetId: string
  userId: string
  sessionId: string
  grantId: string
  use: number
  expiresAt: number
}

export function privateMediaUrl(ticket: MediaTicket): string {
  const payload = Buffer.from(JSON.stringify(ticket)).toString('base64url')
  const signature = hmac('private-media-transfer-v1', payload)
  return `/api/assets/${encodeURIComponent(ticket.assetId)}?transfer=${payload}.${signature}&download=1`
}

export function readMediaTicket(raw: string, assetId: string, now = Date.now()): MediaTicket {
  if (raw.length > 2048) throw notFound('File not found.')
  const [payload, signature, extra] = raw.split('.')
  if (!payload || !signature || extra || !safeEqual(signature, hmac('private-media-transfer-v1', payload))) {
    throw notFound('File not found.')
  }
  try {
    const ticket = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as MediaTicket
    if (ticket.v !== 1 || ticket.assetId !== assetId || !ticket.userId || !ticket.sessionId || !ticket.grantId
      || !Number.isSafeInteger(ticket.use) || ticket.use < 1 || !Number.isSafeInteger(ticket.expiresAt)
      || ticket.expiresAt <= now) throw new Error('invalid')
    return ticket
  } catch {
    throw notFound('File not found.')
  }
}
