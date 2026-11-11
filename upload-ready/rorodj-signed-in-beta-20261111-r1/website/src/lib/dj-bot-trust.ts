import 'server-only'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { getEnv } from './env'

export const DJ_ASSERTION_HEADER = 'x-roro-bridge-assertion'
export const DJ_SIGNATURE_HEADER = 'x-roro-bridge-signature'
const idPattern = /^[A-Za-z0-9_-]{1,128}$/
const noncePattern = /^[A-Za-z0-9_-]{16,128}$/

export type WebsiteIdentity = { userId: string; sessionId: string }
export type IntrospectionClaims = {
  v: 1; iss: 'dj-api'; aud: 'roro-website'; sub: string; sid: string
  iat: number; exp: number; nonce: string
}

export function djBridgeSecret(): string {
  const secret = getEnv().djBridgeSecret
  if (!secret || secret.length < 32) throw new Error('DJ bridge is not configured')
  return secret
}

export function bodyDigest(body: Uint8Array): string {
  return createHash('sha256').update(body).digest('hex')
}

/** Sign the exact encoded header, not a reserialised object. Direction,
 * method, complete canonical path and raw body digest are signed together.
 * Browser cookies, website tokens and passwords never cross this bridge.
 */
export function createDjAssertion(identity: WebsiteIdentity, method: string, path: string,
  body: Uint8Array, key = djBridgeSecret(), now = Math.floor(Date.now() / 1000)) {
  if (!idPattern.test(identity.userId) || !idPattern.test(identity.sessionId)) throw new Error('Invalid website identity')
  const claims = {
    v: 1, iss: 'roro-website', aud: 'dj-api', sub: identity.userId, sid: identity.sessionId,
    iat: now, exp: now + 30, nonce: randomBytes(16).toString('hex'),
    method, path, body_sha256: bodyDigest(body),
  }
  const assertion = Buffer.from(JSON.stringify(claims)).toString('base64url')
  return {
    [DJ_ASSERTION_HEADER]: assertion,
    [DJ_SIGNATURE_HEADER]: createHmac('sha256', key).update(assertion).digest('hex'),
  }
}

/** Read-only reverse assertion. Fresh website DB state is checked separately;
 * replaying one of these short assertions can never issue a website login.
 */
export function verifyDjIntrospection(headers: Headers, key = djBridgeSecret(),
  now = Math.floor(Date.now() / 1000)): IntrospectionClaims | null {
  const encoded = headers.get(DJ_ASSERTION_HEADER) ?? ''
  const signature = headers.get(DJ_SIGNATURE_HEADER) ?? ''
  if (!/^[A-Za-z0-9_-]{1,4096}$/.test(encoded) || !/^[a-f0-9]{64}$/.test(signature)) return null
  const expected = createHmac('sha256', key).update(encoded).digest()
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return null
  try {
    const bytes = Buffer.from(encoded, 'base64url')
    if (bytes.toString('base64url') !== encoded) return null
    const data = JSON.parse(bytes.toString('utf8'))
    if (!data || Array.isArray(data) || Object.keys(data).sort().join(',') !== 'aud,exp,iat,iss,nonce,sid,sub,v') return null
    if (data.v !== 1 || data.iss !== 'dj-api' || data.aud !== 'roro-website'
      || typeof data.sub !== 'string' || !idPattern.test(data.sub)
      || typeof data.sid !== 'string' || !idPattern.test(data.sid)
      || typeof data.nonce !== 'string' || !noncePattern.test(data.nonce)
      || !Number.isSafeInteger(data.iat) || !Number.isSafeInteger(data.exp)
      || data.iat > now + 5 || data.exp <= now || data.exp <= data.iat || data.exp > data.iat + 30) return null
    return data as IntrospectionClaims
  } catch { return null }
}
