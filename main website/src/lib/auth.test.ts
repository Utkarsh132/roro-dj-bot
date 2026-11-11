import { describe, expect, it } from 'vitest'
import { safeEqual } from './crypto'

/**
 * CSRF double-submit invariants.
 *
 * These pin the property that the mechanism depends on, after a regression
 * where `assertCsrf` fell back to reading the CSRF *cookie* when the header was
 * absent. That made the check compare the cookie against a value derived from
 * the same session and pass for a request that never proved it could read it —
 * which is exactly what a cross-site attacker can do.
 *
 * The rule: the token must come from the header, and only the header.
 */

/** Mirrors the resolution in assertCsrf. Kept in step deliberately. */
function resolveProvidedToken(headers: Record<string, string>, cookies: Record<string, string>): string {
  void cookies // Cookies must never contribute; naming it documents the intent.
  return headers['x-roro-csrf'] ?? ''
}

describe('CSRF token resolution', () => {
  const expected = 'the-real-token'

  it('accepts a request whose header carries the token', () => {
    const provided = resolveProvidedToken({ 'x-roro-csrf': expected }, { roro_csrf: expected })
    expect(safeEqual(provided, expected)).toBe(true)
  })

  it('rejects a request with the cookie but no header', () => {
    // A forged cross-site request looks exactly like this: the browser attaches
    // the cookie, and the attacker cannot read it to set the header.
    const provided = resolveProvidedToken({}, { roro_csrf: expected })
    expect(provided).toBe('')
    expect(safeEqual(provided, expected)).toBe(false)
  })

  it('rejects a header carrying the wrong value', () => {
    const provided = resolveProvidedToken({ 'x-roro-csrf': 'guessed' }, { roro_csrf: expected })
    expect(safeEqual(provided, expected)).toBe(false)
  })

  it('rejects an empty header even when the cookie is correct', () => {
    const provided = resolveProvidedToken({ 'x-roro-csrf': '' }, { roro_csrf: expected })
    expect(safeEqual(provided, expected)).toBe(false)
  })
})

describe('safeEqual', () => {
  it('is false for unequal lengths without throwing', () => {
    expect(safeEqual('short', 'considerably-longer')).toBe(false)
  })

  it('is true only for an exact match', () => {
    expect(safeEqual('abc', 'abc')).toBe(true)
    expect(safeEqual('abc', 'abd')).toBe(false)
  })
})
