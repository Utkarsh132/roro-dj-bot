import { describe, expect, it } from 'vitest'
import { __resetEnvForTests } from './env'

/**
 * The env validator is the last thing standing between a misconfigured deploy
 * and a live server that takes fake payments, swallows mail, or signs sessions
 * with a placeholder. Its rules are security policy, so they are tested as
 * such — particularly the distinction between a *build*, which serves no
 * traffic, and a *running server*, which does.
 */

const BASE = {
  NODE_ENV: 'production',
  APP_URL: 'https://roro.example',
  AUTH_SECRET: 'a-sufficiently-long-auth-secret-value-here',
  DATABASE_URL: 'postgresql://user:pass@host:5432/roro',
  PAYMENT_WEBHOOK_SECRET: 'a-strong-webhook-secret',
  PAYMENT_PROVIDER: 'stripe',
  EMAIL_DRIVER: 'smtp',
} as const

function load(overrides: Record<string, string | undefined> = {}) {
  return __resetEnvForTests({ ...BASE, ...overrides })
}

describe('required configuration', () => {
  it('accepts a complete production environment', () => {
    expect(load().isProduction).toBe(true)
  })

  it('rejects a missing AUTH_SECRET', () => {
    expect(() => load({ AUTH_SECRET: undefined })).toThrow(/AUTH_SECRET is required/)
  })

  it('rejects a short AUTH_SECRET, which is the whole point of having one', () => {
    expect(() => load({ AUTH_SECRET: 'too-short' })).toThrow(/at least 32 characters/)
  })

  it('rejects the placeholder AUTH_SECRET shipped in .env.example', () => {
    expect(() => load({ AUTH_SECRET: 'replace-me-with-a-real-secret-value-here' })).toThrow(
      /placeholder/,
    )
  })

  it('rejects a missing DATABASE_URL', () => {
    expect(() => load({ DATABASE_URL: undefined })).toThrow(/DATABASE_URL is required/)
  })

  it('requires S3 credentials only when the S3 driver is selected', () => {
    expect(() => load({ STORAGE_DRIVER: 's3' })).toThrow(/S3_ACCESS_KEY_ID is required/)
    expect(load({ STORAGE_DRIVER: 'local' }).storage.driver).toBe('local')
  })

  it('allows the local DJ bridge to be absent but rejects weak configured keys', () => {
    expect(load().djBridgeSecret).toBeUndefined()
    expect(() => load({ RORO_DJ_BRIDGE_SECRET: 'short' })).toThrow(/RORO_DJ_BRIDGE_SECRET/)
    expect(load({ RORO_DJ_BRIDGE_SECRET: 'a-separate-strong-local-bridge-secret-value' }).djBridgeSecret).toBeTruthy()
  })
})

describe('production policy is scoped to a running server, not a build', () => {
  // `next build` runs with NODE_ENV=production but never serves a request.
  // These checks must not block compilation, or the image cannot be built at
  // all — which is exactly the failure this scoping was introduced to fix.
  const BUILD = { NEXT_PHASE: 'phase-production-build' }

  it('refuses a simulated payment provider on a live server', () => {
    expect(() => load({ PAYMENT_PROVIDER: 'simulated' })).toThrow(/must not be used in production/)
  })

  it('refuses the console email driver on a live server', () => {
    expect(() => load({ EMAIL_DRIVER: 'console' })).toThrow(/must not be used in production/)
  })

  it('allows both during a build', () => {
    const env = load({ ...BUILD, PAYMENT_PROVIDER: 'simulated', EMAIL_DRIVER: 'console' })
    expect(env.payments.provider).toBe('simulated')
  })

  it('allows both in an explicitly declared demo deployment', () => {
    const env = load({ APP_ENV: 'demo', PAYMENT_PROVIDER: 'simulated', EMAIL_DRIVER: 'console' })
    expect(env.appEnv).toBe('demo')
  })
})

describe('webhook secret', () => {
  it('is required on a live production server', () => {
    expect(() => load({ PAYMENT_WEBHOOK_SECRET: undefined })).toThrow(
      /PAYMENT_WEBHOOK_SECRET must be set/,
    )
  })

  it('rejects a weak value rather than accepting a token gesture', () => {
    expect(() => load({ PAYMENT_WEBHOOK_SECRET: 'short' })).toThrow(/PAYMENT_WEBHOOK_SECRET/)
  })

  it('is not required during a build, which verifies no webhooks', () => {
    const env = load({ NEXT_PHASE: 'phase-production-build', PAYMENT_WEBHOOK_SECRET: undefined })
    expect(env.payments.webhookSecret).toBe('')
  })

  it('is still required in a demo deployment — the simulated provider signs its own callbacks, so an unauthenticated endpoint is a hole either way', () => {
    expect(() => load({ APP_ENV: 'demo', PAYMENT_WEBHOOK_SECRET: undefined })).toThrow(
      /PAYMENT_WEBHOOK_SECRET must be set/,
    )
  })

  it('is not required outside production', () => {
    const env = load({ NODE_ENV: 'development', PAYMENT_WEBHOOK_SECRET: undefined })
    expect(env.isProduction).toBe(false)
  })
})

describe('value coercion', () => {
  it('strips trailing slashes from APP_URL so URL building cannot double up', () => {
    expect(load({ APP_URL: 'https://roro.example///' }).appUrl).toBe('https://roro.example')
  })

  it('rejects a non-integer fee rather than silently defaulting', () => {
    expect(() => load({ PLATFORM_FEE_BPS: 'seven-fifty' })).toThrow(/must be an integer/)
  })

  it('rejects an unknown storage driver', () => {
    expect(() => load({ STORAGE_DRIVER: 'dropbox' })).toThrow(/STORAGE_DRIVER must be one of/)
  })
})

describe('per-process database connection budget', () => {
  it('retains the established pool size and idle timeout with a bounded connection wait', () => {
    expect(load().databasePool).toEqual({ max: 10, connectionTimeoutMillis: 10_000, idleTimeoutMillis: 10_000 })
  })

  it('accepts independently configured web and worker budgets', () => {
    expect(load({ DATABASE_POOL_MAX: '4', DATABASE_CONNECTION_TIMEOUT_MS: '5000', DATABASE_IDLE_TIMEOUT_MS: '30000' }).databasePool)
      .toEqual({ max: 4, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000 })
    expect(load({ DATABASE_POOL_MAX: '2' }).databasePool.max).toBe(2)
  })

  it.each([
    ['DATABASE_POOL_MAX', '0'], ['DATABASE_POOL_MAX', '65'], ['DATABASE_POOL_MAX', '4junk'],
    ['DATABASE_POOL_MAX', '1.5'], ['DATABASE_POOL_MAX', '-2'],
    ['DATABASE_CONNECTION_TIMEOUT_MS', '0'], ['DATABASE_CONNECTION_TIMEOUT_MS', '60001'],
    ['DATABASE_IDLE_TIMEOUT_MS', '999'], ['DATABASE_IDLE_TIMEOUT_MS', '300001'],
  ])('rejects unsafe or malformed %s=%s at startup', (key, value) => {
    expect(() => load({ [key]: value })).toThrow(new RegExp(key))
  })
})
