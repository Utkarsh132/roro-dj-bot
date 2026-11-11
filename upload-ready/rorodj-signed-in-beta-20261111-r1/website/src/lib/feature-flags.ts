import 'server-only'
import { bucketOf } from './crypto'
import { db, type DbClient } from './db'
import { getEnv } from './env'
import { featureDisabled } from './errors'

/**
 * Feature flags.
 *
 * The key union lives here rather than in the database so a typo cannot
 * silently disable a feature: an unknown key is a compile error, and the
 * database row is only the *state* of a key this file already knows about.
 *
 * A percentage rollout buckets on the user id, not on the request, so a user
 * who lands in the rollout stays in it. Flicker between requests would make a
 * half-released feature feel broken rather than absent.
 */

export const FEATURE_FLAG_KEYS = [
  'DJ_COPILOT',
  /**
   * Buying anything at all: cart, checkout, licence purchase, payouts.
   *
   * Off during the beta. The platform would be receiving money on a seller's
   * behalf and forwarding it later, which is a regulated payment service in
   * Germany — it needs either a BaFin authorisation or a PSP that holds the
   * funds instead. Neither is in place, so rather than take payments in a grey
   * area the buying surfaces say plainly that they are not available yet.
   *
   * Everything the flag gates is intact and tested. This is a switch, not a
   * deletion — turning it on is one environment variable once the payment
   * arrangement exists.
   */
  'PAYMENTS',
  'SOCIAL_FEED',
  'AUDIO_FINGERPRINTING',
  'VIDEO_CALLS',
  'DAC7_EXPORT',
  'ADVANCED_ANALYTICS',
  'EXCLUSIVE_LICENSES',
  'CREATOR_VERIFICATION',
] as const

export type FeatureFlagKey = (typeof FEATURE_FLAG_KEYS)[number]

export interface FeatureFlagDefinition {
  key: FeatureFlagKey
  description: string
  isEnabled: boolean
  rolloutPercent: number
}

/**
 * Seed state for a fresh environment. Everything that is not finished ships
 * off, because a flag that defaults to on is indistinguishable from no flag.
 */
export const DEFAULT_FEATURE_FLAGS: readonly FeatureFlagDefinition[] = [
  {
    key: 'DJ_COPILOT',
    description: 'Independent DJ Copilot availability. Beta membership is separately checked against exact website user IDs.',
    isEnabled: false,
    rolloutPercent: 0,
  },
  {
    key: 'PAYMENTS',
    description:
      'Cart, checkout, licence purchase and payouts. Off during the beta — see the note on the key.',
    isEnabled: false,
    rolloutPercent: 0,
  },
  {
    key: 'SOCIAL_FEED',
    description: 'Home feed of posts, reactions and comments.',
    isEnabled: true,
    rolloutPercent: 100,
  },
  {
    key: 'AUDIO_FINGERPRINTING',
    description: 'Fingerprint uploaded audio to detect duplicate or infringing uploads.',
    isEnabled: false,
    rolloutPercent: 0,
  },
  {
    key: 'VIDEO_CALLS',
    description: 'In-project video sessions between client and provider.',
    isEnabled: false,
    rolloutPercent: 0,
  },
  {
    key: 'DAC7_EXPORT',
    description: 'DAC7 seller reporting export for platform operators.',
    isEnabled: false,
    rolloutPercent: 0,
  },
  {
    key: 'ADVANCED_ANALYTICS',
    description: 'Extended producer analytics: cohorts, funnels and per-track breakdowns.',
    isEnabled: true,
    rolloutPercent: 25,
  },
  {
    key: 'EXCLUSIVE_LICENSES',
    description: 'Exclusive licence tiers that retire a beat on sale.',
    isEnabled: true,
    rolloutPercent: 100,
  },
  {
    key: 'CREATOR_VERIFICATION',
    description: 'Staff-operated identity verification workflow behind the VERIFIED badge.',
    isEnabled: false,
    rolloutPercent: 0,
  },
] as const

/** The minimum a flag check needs to know about the caller. */
export interface FlagAudience {
  id: string
}

export interface FeatureFlagState {
  key: FeatureFlagKey
  isEnabled: boolean
  rolloutPercent: number
  /** True when the flag is on because of FEATURE_FLAGS_FORCE_ON, not the row. */
  isForced: boolean
  /** Null when the flag has no row yet — treated as off. */
  updatedAt: Date | null
}

export function isFeatureFlagKey(value: string): value is FeatureFlagKey {
  return (FEATURE_FLAG_KEYS as readonly string[]).includes(value)
}

// ---------------------------------------------------------------------------
// Rollout bucketing
// ---------------------------------------------------------------------------

/**
 * Whether a user falls inside a percentage rollout.
 *
 * Pure and deterministic: the same (userId, key) always yields the same answer
 * for a given percentage, and the flag key salts the hash so a user who is
 * unlucky in one rollout is not systematically unlucky in every other.
 */
export function isInRollout(userId: string, key: FeatureFlagKey, rolloutPercent: number): boolean {
  if (rolloutPercent <= 0) return false
  if (rolloutPercent >= 100) return true
  return bucketOf(userId, key) < rolloutPercent
}

/** Exposed for admin tooling that needs to explain why a user sees a feature. */
export function rolloutBucket(userId: string, key: FeatureFlagKey): number {
  return bucketOf(userId, key)
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/**
 * Flags are read on nearly every request, so the whole (tiny) table is cached
 * in-process for a few seconds. The TTL is short enough that a kill switch
 * still takes effect quickly without needing cache invalidation plumbing.
 */
const CACHE_TTL_MS = 5_000

interface FlagCache {
  expiresAt: number
  rows: Map<string, { isEnabled: boolean; rolloutPercent: number; updatedAt: Date }>
}

let cache: FlagCache | null = null
let inFlight: Promise<FlagCache> | null = null

async function loadFlags(client: DbClient): Promise<FlagCache> {
  const now = Date.now()
  if (cache && cache.expiresAt > now) return cache
  // Collapse concurrent misses onto one query rather than stampeding the table.
  if (inFlight) return inFlight

  inFlight = (async () => {
    try {
      const rows = await client.featureFlag.findMany({
        select: { key: true, isEnabled: true, rolloutPercent: true, updatedAt: true },
      })
      cache = {
        expiresAt: Date.now() + CACHE_TTL_MS,
        rows: new Map(
          rows.map((row) => [
            row.key,
            { isEnabled: row.isEnabled, rolloutPercent: row.rolloutPercent, updatedAt: row.updatedAt },
          ]),
        ),
      }
      return cache
    } finally {
      inFlight = null
    }
  })()

  return inFlight
}

/** Drop the in-process cache — for tests and for the admin flag editor. */
export function invalidateFeatureFlagCache(): void {
  cache = null
}

function forcedOn(key: FeatureFlagKey): boolean {
  return getEnv().featureFlagsForceOn.includes(key)
}

/** The resolved state of one flag, ignoring any particular user. */
export async function getFeatureFlagState(
  key: FeatureFlagKey,
  client: DbClient = db,
): Promise<FeatureFlagState> {
  const { rows } = await loadFlags(client)
  const row = rows.get(key)
  const isForced = forcedOn(key)
  return {
    key,
    isEnabled: isForced || (row?.isEnabled ?? false),
    rolloutPercent: isForced ? 100 : (row?.rolloutPercent ?? 0),
    isForced,
    updatedAt: row?.updatedAt ?? null,
  }
}

/**
 * Is `key` on for this user?
 *
 * A flag with no row is off. That is deliberate: a feature whose flag was never
 * created has never been reviewed, and failing open would ship it by accident.
 * An anonymous caller only sees a flag that is on at 100% — there is no stable
 * identity to bucket, and bucketing a per-request value would flicker.
 */
export async function isFeatureEnabled(
  key: FeatureFlagKey,
  user?: FlagAudience | null,
  client: DbClient = db,
): Promise<boolean> {
  const state = await getFeatureFlagState(key, client)
  if (!state.isEnabled) return false
  if (state.rolloutPercent >= 100) return true
  if (!user) return false
  return isInRollout(user.id, key, state.rolloutPercent)
}

/** Resolve every flag at once, for bootstrapping a page or the admin screen. */
export async function getEnabledFeatures(
  user?: FlagAudience | null,
  client: DbClient = db,
): Promise<Record<FeatureFlagKey, boolean>> {
  const entries = await Promise.all(
    FEATURE_FLAG_KEYS.map(async (key) => [key, await isFeatureEnabled(key, user, client)] as const),
  )
  return Object.fromEntries(entries) as Record<FeatureFlagKey, boolean>
}

/**
 * Guard a service entry point. Throws FEATURE_DISABLED, which serialises to a
 * 403 with a stable code the UI can turn into an "unavailable" state instead of
 * a generic error.
 */
export async function requireFeature(
  key: FeatureFlagKey,
  user?: FlagAudience | null,
  client: DbClient = db,
): Promise<void> {
  if (!(await isFeatureEnabled(key, user, client))) throw featureDisabled(key)
}
