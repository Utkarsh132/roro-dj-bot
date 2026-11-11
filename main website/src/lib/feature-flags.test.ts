import { describe, expect, it } from 'vitest'
import { bucketOf } from './crypto'
import {
  DEFAULT_FEATURE_FLAGS,
  FEATURE_FLAG_KEYS,
  isFeatureFlagKey,
  isInRollout,
  rolloutBucket,
  type FeatureFlagKey,
} from './feature-flags'

function userIds(count: number, prefix = 'user'): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}-${index}`)
}

describe('flag definitions', () => {
  it('ships a default definition for every key', () => {
    expect(DEFAULT_FEATURE_FLAGS.map((flag) => flag.key).sort()).toEqual([...FEATURE_FLAG_KEYS].sort())
  })

  it('keeps rollout percentages inside 0–100', () => {
    for (const flag of DEFAULT_FEATURE_FLAGS) {
      expect(flag.rolloutPercent).toBeGreaterThanOrEqual(0)
      expect(flag.rolloutPercent).toBeLessThanOrEqual(100)
    }
  })

  it('rejects keys that are not part of the union', () => {
    expect(isFeatureFlagKey('SOCIAL_FEED')).toBe(true)
    expect(isFeatureFlagKey('social_feed')).toBe(false)
    expect(isFeatureFlagKey('TOTALLY_MADE_UP')).toBe(false)
  })
})

describe('rollout bucketing', () => {
  it('gives a user the same bucket on every call', () => {
    for (const id of userIds(50)) {
      const first = rolloutBucket(id, 'ADVANCED_ANALYTICS')
      for (let attempt = 0; attempt < 5; attempt += 1) {
        expect(rolloutBucket(id, 'ADVANCED_ANALYTICS')).toBe(first)
      }
    }
  })

  it('keeps a user in the rollout across repeated checks', () => {
    const included = userIds(200).filter((id) => isInRollout(id, 'ADVANCED_ANALYTICS', 25))
    expect(included.length).toBeGreaterThan(0)
    for (const id of included) {
      expect(isInRollout(id, 'ADVANCED_ANALYTICS', 25)).toBe(true)
    }
  })

  it('produces buckets in 0–99', () => {
    for (const id of userIds(500)) {
      const bucket = rolloutBucket(id, 'VIDEO_CALLS')
      expect(bucket).toBeGreaterThanOrEqual(0)
      expect(bucket).toBeLessThan(100)
    }
  })

  it('spreads users roughly uniformly across deciles', () => {
    const ids = userIds(20_000, 'uniform')
    const deciles = new Array<number>(10).fill(0)
    for (const id of ids) deciles[Math.floor(rolloutBucket(id, 'SOCIAL_FEED') / 10)] += 1

    const expected = ids.length / 10
    for (const count of deciles) {
      // ±15% of the expected share is a wide band on 20k samples; a hash that
      // clustered users into a few buckets would blow straight past it.
      expect(count).toBeGreaterThan(expected * 0.85)
      expect(count).toBeLessThan(expected * 1.15)
    }
  })

  it('includes roughly the requested percentage of users', () => {
    const ids = userIds(20_000, 'share')
    for (const percent of [10, 25, 50, 75]) {
      const included = ids.filter((id) => isInRollout(id, 'DAC7_EXPORT', percent)).length
      expect(included / ids.length).toBeGreaterThan(percent / 100 - 0.02)
      expect(included / ids.length).toBeLessThan(percent / 100 + 0.02)
    }
  })

  it('salts each flag separately so one user is not unlucky everywhere', () => {
    const ids = userIds(2_000, 'salt')
    const differing = ids.filter(
      (id) => rolloutBucket(id, 'SOCIAL_FEED') !== rolloutBucket(id, 'VIDEO_CALLS'),
    )
    expect(differing.length / ids.length).toBeGreaterThan(0.9)
  })

  it('treats the boundary as exclusive at the bucket, inclusive above it', () => {
    const key: FeatureFlagKey = 'EXCLUSIVE_LICENSES'
    for (const id of userIds(100, 'boundary')) {
      const bucket = bucketOf(id, key)
      expect(isInRollout(id, key, bucket)).toBe(false)
      expect(isInRollout(id, key, bucket + 1)).toBe(true)
    }
  })

  it('is nobody at 0% and everybody at 100%', () => {
    for (const id of userIds(200, 'edges')) {
      expect(isInRollout(id, 'AUDIO_FINGERPRINTING', 0)).toBe(false)
      expect(isInRollout(id, 'AUDIO_FINGERPRINTING', -10)).toBe(false)
      expect(isInRollout(id, 'AUDIO_FINGERPRINTING', 100)).toBe(true)
      expect(isInRollout(id, 'AUDIO_FINGERPRINTING', 150)).toBe(true)
    }
  })
})
