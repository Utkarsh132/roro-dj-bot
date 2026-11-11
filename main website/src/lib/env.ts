import 'server-only'

/**
 * Validated server environment.
 *
 * Read this instead of `process.env` anywhere in server code. Missing or
 * malformed configuration fails loudly at first access rather than producing a
 * subtly broken runtime — and production applies stricter rules than dev.
 */

type Raw = Record<string, string | undefined>

class EnvError extends Error {
  constructor(problems: string[]) {
    super(
      `Invalid environment configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}\n\n` +
        `See .env.example for the full contract.`,
    )
    this.name = 'EnvError'
  }
}

function build(raw: Raw) {
  const problems: string[] = []

  const nodeEnv = raw.NODE_ENV ?? 'development'
  const isProduction = nodeEnv === 'production'
  const isTest = nodeEnv === 'test'

  function str(key: string, fallback?: string): string {
    const value = raw[key]?.trim()
    if (value) return value
    if (fallback !== undefined) return fallback
    problems.push(`${key} is required`)
    return ''
  }

  function optional(key: string): string | undefined {
    const value = raw[key]?.trim()
    return value ? value : undefined
  }

  function int(key: string, fallback: number): number {
    const value = raw[key]?.trim()
    if (!value) return fallback
    const parsed = Number.parseInt(value, 10)
    if (!Number.isFinite(parsed)) {
      problems.push(`${key} must be an integer, got ${JSON.stringify(value)}`)
      return fallback
    }
    return parsed
  }

  function bool(key: string, fallback: boolean): boolean {
    const value = raw[key]?.trim().toLowerCase()
    if (value === undefined || value === '') return fallback
    if (['1', 'true', 'yes', 'on'].includes(value)) return true
    if (['0', 'false', 'no', 'off'].includes(value)) return false
    problems.push(`${key} must be a boolean, got ${JSON.stringify(value)}`)
    return fallback
  }

  function boundedInt(key: string, fallback: number, minimum: number, maximum: number): number {
    const value = raw[key]?.trim()
    if (!value) return fallback
    const parsed = /^\d+$/.test(value) ? Number(value) : NaN
    if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
      problems.push(`${key} must be an integer between ${minimum} and ${maximum}`)
      return fallback
    }
    return parsed
  }

  function oneOf<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
    const value = raw[key]?.trim() as T | undefined
    if (!value) return fallback
    if (!allowed.includes(value)) {
      problems.push(`${key} must be one of ${allowed.join(' | ')}, got ${JSON.stringify(value)}`)
      return fallback
    }
    return value
  }

  const authSecret = str('AUTH_SECRET', isTest ? 'test-secret-value-for-automated-tests-only' : undefined)
  if (authSecret && authSecret.length < 32) {
    problems.push('AUTH_SECRET must be at least 32 characters')
  }
  if (isProduction && authSecret.startsWith('replace-me')) {
    problems.push('AUTH_SECRET still holds the placeholder value from .env.example')
  }

  // Separate from website session signing. The local DJ bridge is disabled
  // when absent; a configured key must not be a guessable placeholder.
  const djBridgeSecret = optional('RORO_DJ_BRIDGE_SECRET')
  if (djBridgeSecret && (djBridgeSecret.length < 32 || djBridgeSecret.startsWith('replace-me'))) {
    problems.push('RORO_DJ_BRIDGE_SECRET must be a strong value of at least 32 characters')
  }
  const djWebsiteOrigins = (raw.RORO_DJ_WEBSITE_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  for (const origin of djWebsiteOrigins) {
    try {
      const url = new URL(origin)
      if (url.protocol !== 'https:' || url.origin !== origin || origin.includes('*') || url.username || url.password) throw new Error()
    } catch { problems.push('RORO_DJ_WEBSITE_ORIGINS must contain exact HTTPS origins') }
  }
  const djUpstreamOrigin = str('RORO_DJ_UPSTREAM_ORIGIN', 'http://127.0.0.1:8000')
  try {
    const url = new URL(djUpstreamOrigin)
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    if (url.origin !== djUpstreamOrigin || url.username || url.password || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))) throw new Error()
    if (djWebsiteOrigins.length && !djBridgeSecret) problems.push('Public-domain DJ bridge requires RORO_DJ_BRIDGE_SECRET')
  } catch { problems.push('RORO_DJ_UPSTREAM_ORIGIN must be an exact HTTPS or loopback HTTP origin') }

  const storageDriver = oneOf('STORAGE_DRIVER', ['s3', 'local'] as const, 'local')
  const paymentProvider = oneOf('PAYMENT_PROVIDER', ['simulated', 'stripe'] as const, 'simulated')
  const emailDriver = oneOf('EMAIL_DRIVER', ['console', 'file', 'smtp'] as const, 'console')

  const webhookSecret = raw.PAYMENT_WEBHOOK_SECRET?.trim() ?? ''

  if (storageDriver === 's3') {
    for (const key of ['S3_ENDPOINT', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY']) {
      if (!raw[key]?.trim()) problems.push(`${key} is required when STORAGE_DRIVER=s3`)
    }
  }

  // `next build` runs with NODE_ENV=production but serves no requests, so these
  // policy checks would block compilation entirely. They exist to stop a *live*
  // server taking fake payments or silently swallowing mail, so they are scoped
  // to runtime. APP_ENV=demo is an explicit, deliberate opt-out for a demo
  // deployment that has no real customers.
  const isBuildPhase = raw.NEXT_PHASE === 'phase-production-build'
  const isDemoDeployment = (raw.APP_ENV ?? '').trim() === 'demo'

  if (isProduction && !isBuildPhase) {
    // Belongs here rather than above: a build signs nothing and verifies no
    // webhook, so demanding the secret at compile time only breaks the build.
    // A demo deployment is not exempt — the simulated provider still signs its
    // callbacks, and an unauthenticated payment webhook is a hole either way.
    if (webhookSecret.length < 16) {
      problems.push('PAYMENT_WEBHOOK_SECRET must be set to a strong value in production')
    }
  }

  if (isProduction && !isBuildPhase && !isDemoDeployment) {
    if (paymentProvider === 'simulated') {
      problems.push(
        'PAYMENT_PROVIDER=simulated must not be used in production. ' +
          'Set a real provider, or set APP_ENV=demo to run a demo deployment.',
      )
    }
    if (emailDriver === 'console') {
      problems.push(
        'EMAIL_DRIVER=console must not be used in production. ' +
          'Configure SMTP, or set APP_ENV=demo to run a demo deployment.',
      )
    }
  }

  const env = {
    nodeEnv,
    isProduction,
    isTest,
    isDevelopment: !isProduction && !isTest,

    appEnv: str('APP_ENV', nodeEnv),
    appUrl: str('APP_URL', 'http://localhost:3000').replace(/\/+$/, ''),
    appName: str('APP_NAME', 'RORO music'),
    authSecret,
    djBridgeSecret,
    djWebsiteOrigins,
    djUpstreamOrigin,
    djBetaMode: bool('RORO_DJ_BETA_MODE', false),
    djCopilotEnabled: bool('RORO_DJ_COPILOT_ENABLED', true),
    feedbackReviewerUserIds: (raw.FEEDBACK_REVIEWER_USER_IDS ?? '').split(',').map(s => s.trim()).filter(s => /^[A-Za-z0-9_-]{1,100}$/.test(s)),

    databaseUrl: str('DATABASE_URL', isTest ? 'postgresql://roro:roro_dev_password@localhost:55432/roro_test' : undefined),
    // Budgets apply per process, including every worker and web replica.
    // Keep pg's existing pool/idle defaults, but bound connection acquisition.
    databasePool: {
      max: boundedInt('DATABASE_POOL_MAX', 10, 1, 64),
      connectionTimeoutMillis: boundedInt('DATABASE_CONNECTION_TIMEOUT_MS', 10_000, 100, 60_000),
      idleTimeoutMillis: boundedInt('DATABASE_IDLE_TIMEOUT_MS', 10_000, 1_000, 300_000),
    },
    redisUrl: optional('REDIS_URL'),

    storage: {
      driver: storageDriver,
      bucket: str('STORAGE_BUCKET', 'roro-media'),
      localDir: str('LOCAL_STORAGE_DIR', './.storage'),
      s3: {
        endpoint: optional('S3_ENDPOINT'),
        region: str('S3_REGION', 'us-east-1'),
        accessKeyId: optional('S3_ACCESS_KEY_ID'),
        secretAccessKey: optional('S3_SECRET_ACCESS_KEY'),
        forcePathStyle: bool('S3_FORCE_PATH_STYLE', true),
      },
    },

    media: {
      ffmpegPath: str('FFMPEG_PATH', 'ffmpeg'),
      ffprobePath: str('FFPROBE_PATH', 'ffprobe'),
      maxAudioBytes: int('MAX_AUDIO_UPLOAD_BYTES', 200 * 1024 * 1024),
      maxImageBytes: int('MAX_IMAGE_UPLOAD_BYTES', 15 * 1024 * 1024),
    },

    payments: {
      provider: paymentProvider,
      webhookSecret,
      currency: str('PLATFORM_CURRENCY', 'EUR'),
      platformFeeBps: int('PLATFORM_FEE_BPS', 750),
    },

    email: {
      driver: emailDriver,
      from: str('EMAIL_FROM', 'RORO music <no-reply@roro.example>'),
      smtpUrl: optional('SMTP_URL'),
    },

    featureFlagsForceOn: (raw.FEATURE_FLAGS_FORCE_ON ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),

    seed: {
      randomSeed: str('SEED_RANDOM_SEED', 'roro-demo-2026'),
      demoPassword: str('SEED_DEMO_PASSWORD', 'RoroDemo!2026'),
    },
  } as const

  if (problems.length > 0) throw new EnvError(problems)
  return env
}

export type Env = ReturnType<typeof build>

let cached: Env | undefined

export function getEnv(): Env {
  if (!cached) cached = build(process.env as Raw)
  return cached
}

/** Test-only: rebuild the cached env from a fresh object. */
export function __resetEnvForTests(raw?: Raw): Env {
  cached = build(raw ?? (process.env as Raw))
  return cached
}
