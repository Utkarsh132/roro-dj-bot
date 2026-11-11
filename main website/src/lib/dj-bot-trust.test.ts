import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createDjAssertion, verifyDjIntrospection } from './dj-bot-trust'

const key = 'synthetic-bridge-key-at-least-thirty-two-characters'
const now = 1791711000
const claims = { v: 1, iss: 'dj-api', aud: 'roro-website', sub: 'website-user-a', sid: 'website-session-a', iat: now, exp: now + 30, nonce: '0123456789abcdef' }
function signed(data: object = claims) {
  const encoded = Buffer.from(JSON.stringify(data)).toString('base64url')
  return new Headers({ 'x-roro-bridge-assertion': encoded, 'x-roro-bridge-signature': createHmac('sha256', key).update(encoded).digest('hex') })
}

describe('direction-bound DJ trust assertions', () => {
  it('accepts a correctly signed fresh introspection', () => {
    expect(verifyDjIntrospection(signed(), key, now)).toEqual(claims)
  })
  it.each([
    { exp: now }, { iat: now + 6, exp: now + 30 }, { exp: now + 31 }, { exp: now - 10 },
    { iat: 1.2 }, { sid: '../another-session' }, { sub: '' }, { nonce: 'short' },
    { iss: 'roro-website' }, { aud: 'dj-api' }, { v: 2 }, { email: 'do-not-use@example.test' },
  ])('rejects malformed, stale, substituted or extra claims: %j', patch => {
    expect(verifyDjIntrospection(signed({ ...claims, ...patch }), key, now)).toBeNull()
  })
  it('rejects tampered signatures and forward assertions used in reverse', () => {
    const headers = signed()
    headers.set('x-roro-bridge-signature', '0'.repeat(64))
    expect(verifyDjIntrospection(headers, key, now)).toBeNull()
    const forward = new Headers(createDjAssertion({ userId: claims.sub, sessionId: claims.sid }, 'POST', '/api/v1/chat', new TextEncoder().encode('{}'), key, now))
    expect(verifyDjIntrospection(forward, key, now)).toBeNull()
  })
})
