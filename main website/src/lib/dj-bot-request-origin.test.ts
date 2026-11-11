import { describe, expect, it } from 'vitest'
import { resolveDjRequestOrigin, type DjConnection } from './dj-bot-connection'

const primary = 'https://roro.staging.example.invalid'
const alias = 'https://www.roro.staging.example.invalid'
const alternatePort = 'https://roro.staging.example.invalid:8443'
const configured: DjConnection = {
  websiteOrigins: [primary, alias, alternatePort],
  upstreamOrigin: 'https://copilot.internal.example.invalid',
}
const local: DjConnection = { websiteOrigins: [], upstreamOrigin: 'http://127.0.0.1:8000' }

function request(url: string, host?: string, headers: Record<string, string> = {}) {
  const values = new Headers(headers)
  if (host !== undefined) values.set('host', host)
  return new Request(url, { headers: values })
}

describe('canonical DJ website request origin', () => {
  it.each([
    ['roro.staging.example.invalid', primary],
    ['roro.staging.example.invalid:443', primary],
    ['RORO.STAGING.EXAMPLE.INVALID:443', primary],
    ['www.roro.staging.example.invalid', alias],
    ['www.roro.staging.example.invalid:443', alias],
    ['roro.staging.example.invalid:8443', alternatePort],
  ])('uses the explicitly configured HTTPS origin for actual Host %s behind internal HTTP', (host, expected) => {
    expect(resolveDjRequestOrigin(request('http://next:3000/api/dj-bot/health', host), configured, false)).toBe(expected)
  })

  it('uses the URL authority only when the actual Host header is absent', () => {
    expect(resolveDjRequestOrigin(request(primary + '/api/dj-bot/health'), configured, false)).toBe(primary)
    expect(resolveDjRequestOrigin(request(primary + '/api/dj-bot/health', 'unrelated.example.invalid'), configured, false)).toBeNull()
    expect(resolveDjRequestOrigin(request(primary + '/api/dj-bot/health', ''), configured, false)).toBeNull()
  })

  it.each([
    'unrelated.example.invalid', 'roro.staging.example.invalid.attacker.invalid',
    'roro.staging.example.invalid:80', 'roro.staging.example.invalid:9443',
    'www.roro.staging.example.invalid:8443',
  ])('does not promote unconfigured host or port %s using a trusted-looking internal URL', host => {
    expect(resolveDjRequestOrigin(request(primary + '/api/dj-bot/health', host), configured)).toBeNull()
  })

  it.each([
    'user@roro.staging.example.invalid', 'user:password@roro.staging.example.invalid', '@roro.staging.example.invalid',
    'roro.staging.example.invalid/', 'roro.staging.example.invalid/.',
    'roro.staging.example.invalid/path', 'roro.staging.example.invalid:443/path',
    'roro.staging.example.invalid?target=other', 'roro.staging.example.invalid#fragment',
    'roro.staging.example.invalid\\path', 'https://roro.staging.example.invalid',
    'roro.staging.example.invalid, attacker.invalid', 'roro.staging.example.invalid attacker.invalid',
    'roro.staging.example.invalid:65536', 'roro.staging.example.invalid:-1',
    'roro.staging.example.invalid:443evil', 'roro.staging.example.invalid%00',
  ])('rejects malformed Host authority %s instead of normalizing it into configured access', host => {
    expect(resolveDjRequestOrigin(request('http://next:3000/api/dj-bot/health', host), configured)).toBeNull()
  })

  it('ignores spoofed forwarding headers when the actual Host is unrelated', () => {
    const incoming = request('http://next:3000/api/dj-bot/health', 'attacker.example.invalid', {
      'x-forwarded-host': 'roro.staging.example.invalid', 'x-forwarded-proto': 'https',
      forwarded: 'for=192.0.2.1;host=roro.staging.example.invalid;proto=https',
      origin: primary,
    })
    expect(resolveDjRequestOrigin(incoming, configured)).toBeNull()
  })

  it('ignores forwarding headers rather than overriding an explicitly configured actual Host', () => {
    const incoming = request('http://next:3000/api/dj-bot/health', 'roro.staging.example.invalid', {
      'x-forwarded-host': 'attacker.example.invalid', 'x-forwarded-proto': 'http',
      forwarded: 'host=attacker.example.invalid;proto=http',
    })
    expect(resolveDjRequestOrigin(incoming, configured, false)).toBe(primary)
  })

  it('does not derive authority from the caller-controlled Origin header', () => {
    // The relay must compare this raw Origin to the resolved value separately.
    const incoming = request('http://next:3000/api/dj-bot/health', 'roro.staging.example.invalid', {
      origin: 'https://attacker.example.invalid',
    })
    expect(resolveDjRequestOrigin(incoming, configured, false)).toBe(primary)
  })

  it('does not promote a missing Host through forwarded public authority', () => {
    expect(resolveDjRequestOrigin(request('http://next:3000/api/dj-bot/health', undefined, {
      'x-forwarded-host': 'roro.staging.example.invalid', 'x-forwarded-proto': 'https',
    }), configured)).toBeNull()
  })
})

describe('explicitly bounded local aliases', () => {
  it.each([
    ['http://localhost:3000', '127.0.0.1:3000', 'http://127.0.0.1:3000'],
    ['http://127.0.0.1:3000', 'localhost:3000', 'http://localhost:3000'],
    ['http://127.0.0.1:3000', 'LOCALHOST:3000', 'http://localhost:3000'],
    ['http://[::1]:3000', 'localhost:3000', 'http://localhost:3000'],
    ['http://localhost:3000', '[::1]:3000', 'http://[::1]:3000'],
    ['http://127.0.0.1', 'localhost:80', 'http://localhost'],
    ['https://127.0.0.1', 'localhost:443', 'https://localhost'],
  ])('allows local authority %s with same-scheme/port Host %s', (url, host, expected) => {
    expect(resolveDjRequestOrigin(request(url + '/api/dj-bot/health', host), local)).toBe(expected)
  })

  it.each([
    ['http://127.0.0.1:3000', 'localhost:3001'],
    ['http://127.0.0.1:3000', 'localhost'],
    ['https://127.0.0.1:3000', 'localhost:443'],
    ['http://127.0.0.1:3000', 'attacker.example.invalid:3000'],
    ['http://127.0.0.1:3000', 'localhost.attacker.invalid:3000'],
    ['http://attacker.example.invalid:3000', 'localhost:3000'],
    ['http://next:3000', '127.0.0.1:3000'],
    ['http://0.0.0.0:3000', 'localhost:3000'],
    ['http://localhost:3000', '127.1:3000'],
    ['http://localhost:3000', '0x7f000001:3000'],
    ['http://localhost:3000', '2130706433:3000'],
  ])('denies local fallback when internal authority %s and actual Host %s do not satisfy both local bounds', (url, host) => {
    expect(resolveDjRequestOrigin(request(url + '/api/dj-bot/health', host), local)).toBeNull()
  })

  it.each(['localhost:3000', '127.0.0.1:3000', '[::1]:3000'])('disables implicit local fallback for %s when explicitly forbidden', host => {
    expect(resolveDjRequestOrigin(request('http://127.0.0.1:3000/api/dj-bot/health', host), local, false)).toBeNull()
  })

  it('also disables local fallback with an absent Host header', () => {
    expect(resolveDjRequestOrigin(request('http://localhost:3000/api/dj-bot/health'), local, false)).toBeNull()
  })

  it('keeps an explicitly configured HTTPS local authority separate from the fallback flag', () => {
    const connection: DjConnection = { ...local, websiteOrigins: ['https://localhost:8443'] }
    expect(resolveDjRequestOrigin(request('http://next:3000/api/dj-bot/health', 'localhost:8443'), connection, false))
      .toBe('https://localhost:8443')
  })
})
