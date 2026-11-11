import { describe, expect, it } from 'vitest'
import type { BadgeKind } from '@/generated/prisma'
import {
  AUTOMATIC_BADGE_KINDS,
  BADGE_CRITERIA,
  NEW_PRODUCER_THRESHOLDS,
  TOP_PRODUCER_THRESHOLDS,
  evaluateBadgeMetrics,
  type BadgeMetrics,
} from './badges'

const NOW = new Date('2026-08-12T12:00:00.000Z')

/** A seller who clears every TOP_PRODUCER threshold by exactly one step. */
function metrics(overrides: Partial<BadgeMetrics> = {}): BadgeMetrics {
  return {
    userId: 'producer-1',
    now: NOW,
    accountCreatedAt: new Date('2024-01-01T00:00:00.000Z'),
    accountStatus: 'ACTIVE',
    isSeller: true,
    providerType: 'PROFESSIONAL',
    availability: 'AVAILABLE',
    availableFrom: null,
    availableUntil: null,
    windowDays: TOP_PRODUCER_THRESHOLDS.windowDays,
    completedOrdersInWindow: TOP_PRODUCER_THRESHOLDS.minCompletedOrders,
    completedOrdersLifetime: 40,
    averageRating: TOP_PRODUCER_THRESHOLDS.minAverageRating,
    ratingCount: TOP_PRODUCER_THRESHOLDS.minRatingCount,
    repliedEnquiries: 9,
    receivedEnquiries: 10,
    disputesInWindow: 0,
    ...overrides,
  }
}

function earned(input: BadgeMetrics): BadgeKind[] {
  return evaluateBadgeMetrics(input)
    .filter((evaluation) => evaluation.earned)
    .map((evaluation) => evaluation.kind)
}

function evaluation(input: BadgeMetrics, kind: BadgeKind) {
  const found = evaluateBadgeMetrics(input).find((candidate) => candidate.kind === kind)
  if (!found) throw new Error(`no evaluation for ${kind}`)
  return found
}

describe('VERIFIED', () => {
  it('is never auto-granted, however good the numbers are', () => {
    const spotless = metrics({
      completedOrdersInWindow: 5_000,
      averageRating: 5,
      ratingCount: 1_000,
      repliedEnquiries: 500,
      receivedEnquiries: 500,
      disputesInWindow: 0,
    })
    expect(earned(spotless)).not.toContain('VERIFIED')
    expect(evaluation(spotless, 'VERIFIED').earned).toBe(false)
  })

  it('is declared staff-only, so the sync job never touches it', () => {
    expect(BADGE_CRITERIA.VERIFIED.grant).toBe('STAFF_ONLY')
    expect(AUTOMATIC_BADGE_KINDS).not.toContain('VERIFIED')
  })
})

describe('criterion descriptions', () => {
  it('exists for every badge kind, with a rule the user can check', () => {
    for (const [kind, criterion] of Object.entries(BADGE_CRITERIA)) {
      expect(criterion.kind).toBe(kind)
      expect(criterion.label.length).toBeGreaterThan(0)
      expect(criterion.description.length).toBeGreaterThan(20)
      expect(criterion.criterion.length).toBeGreaterThan(20)
    }
  })

  it('returns an evaluation for every kind, earned or not', () => {
    const kinds = evaluateBadgeMetrics(metrics()).map((evaluated) => evaluated.kind)
    expect(new Set(kinds)).toEqual(new Set(Object.keys(BADGE_CRITERIA) as BadgeKind[]))
  })
})

describe('TOP_PRODUCER thresholds', () => {
  const t = TOP_PRODUCER_THRESHOLDS

  it('is earned when every threshold is met exactly', () => {
    expect(earned(metrics())).toContain('TOP_PRODUCER')
  })

  it('is not earned one completed order below the minimum', () => {
    expect(earned(metrics({ completedOrdersInWindow: t.minCompletedOrders - 1 }))).not.toContain('TOP_PRODUCER')
  })

  it('is not earned one review below the minimum review count', () => {
    expect(earned(metrics({ ratingCount: t.minRatingCount - 1 }))).not.toContain('TOP_PRODUCER')
  })

  it('is not earned just under the rating threshold', () => {
    expect(earned(metrics({ averageRating: t.minAverageRating - 0.01 }))).not.toContain('TOP_PRODUCER')
    expect(earned(metrics({ averageRating: t.minAverageRating }))).toContain('TOP_PRODUCER')
  })

  it('is not earned just under the reply-rate threshold', () => {
    expect(earned(metrics({ repliedEnquiries: 89, receivedEnquiries: 100 }))).not.toContain('TOP_PRODUCER')
    expect(earned(metrics({ repliedEnquiries: 90, receivedEnquiries: 100 }))).toContain('TOP_PRODUCER')
  })

  it('is not earned just over the dispute-rate limit', () => {
    // 1 dispute in 10 engagements is 10%, over the 5% limit.
    expect(earned(metrics({ disputesInWindow: 1 }))).not.toContain('TOP_PRODUCER')
    expect(earned(metrics({ completedOrdersInWindow: 20, disputesInWindow: 1 }))).toContain('TOP_PRODUCER')
  })

  it('refuses to assume a reply rate when there were no enquiries', () => {
    const result = evaluation(metrics({ repliedEnquiries: 0, receivedEnquiries: 0 }), 'TOP_PRODUCER')
    expect(result.earned).toBe(false)
    expect(result.evidence.responseRate).toBeNull()
    expect(result.unmet.join(' ')).toMatch(/reply rate cannot be measured/i)
  })

  it('is revoked when a suspended account is re-evaluated', () => {
    expect(earned(metrics({ accountStatus: 'SUSPENDED' }))).not.toContain('TOP_PRODUCER')
  })

  it('carries the evidence the decision was made from', () => {
    const result = evaluation(metrics(), 'TOP_PRODUCER')
    expect(result.evidence).toMatchObject({
      windowDays: t.windowDays,
      completedOrders: t.minCompletedOrders,
      ratingCount: t.minRatingCount,
      disputes: 0,
    })
    expect(result.evidence.responseRate).toBeCloseTo(0.9, 5)
  })
})

describe('NEW_PRODUCER thresholds', () => {
  const t = NEW_PRODUCER_THRESHOLDS
  const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000)

  const newcomer = (overrides: Partial<BadgeMetrics> = {}) =>
    metrics({
      accountCreatedAt: daysAgo(10),
      completedOrdersInWindow: 1,
      completedOrdersLifetime: 1,
      ratingCount: 0,
      averageRating: null,
      repliedEnquiries: 1,
      receivedEnquiries: 1,
      ...overrides,
    })

  it('is earned by a young account with little completed work', () => {
    expect(earned(newcomer())).toContain('NEW_PRODUCER')
  })

  it('is earned on the last day of the age window and lost the day after', () => {
    expect(earned(newcomer({ accountCreatedAt: daysAgo(t.maxAccountAgeDays) }))).toContain('NEW_PRODUCER')
    expect(earned(newcomer({ accountCreatedAt: daysAgo(t.maxAccountAgeDays + 1) }))).not.toContain('NEW_PRODUCER')
  })

  it('is lost one order past the completed-work limit', () => {
    expect(
      earned(newcomer({ completedOrdersLifetime: t.maxCompletedOrdersLifetime })),
    ).toContain('NEW_PRODUCER')
    expect(
      earned(newcomer({ completedOrdersLifetime: t.maxCompletedOrdersLifetime + 1 })),
    ).not.toContain('NEW_PRODUCER')
  })

  it('is never earned by an account that does not sell', () => {
    expect(earned(newcomer({ isSeller: false }))).not.toContain('NEW_PRODUCER')
  })

  it('cannot be held at the same time as TOP_PRODUCER', () => {
    for (const input of [metrics(), newcomer()]) {
      const badges = earned(input)
      expect(badges.includes('TOP_PRODUCER') && badges.includes('NEW_PRODUCER')).toBe(false)
    }
  })
})

describe('provider type badges', () => {
  it('follows the declared trading status', () => {
    expect(earned(metrics({ providerType: 'PROFESSIONAL' }))).toContain('PROFESSIONAL_PROVIDER')
    expect(earned(metrics({ providerType: 'PROFESSIONAL' }))).not.toContain('PRIVATE_PROVIDER')
    expect(earned(metrics({ providerType: 'PRIVATE' }))).toContain('PRIVATE_PROVIDER')
    expect(earned(metrics({ providerType: 'NONE' }))).not.toContain('PROFESSIONAL_PROVIDER')
    expect(earned(metrics({ providerType: 'NONE' }))).not.toContain('PRIVATE_PROVIDER')
  })

  it('says in its description that the status is declared, not assessed', () => {
    expect(BADGE_CRITERIA.PROFESSIONAL_PROVIDER.description).toMatch(/declared/i)
    expect(BADGE_CRITERIA.PROFESSIONAL_PROVIDER.description).toMatch(/not a Roro assessment/i)
  })

  it('is revoked while the account is restricted', () => {
    expect(earned(metrics({ accountStatus: 'RESTRICTED' }))).not.toContain('PROFESSIONAL_PROVIDER')
  })
})

describe('AVAILABLE_NOW', () => {
  it('is earned only while availability says available', () => {
    expect(earned(metrics({ availability: 'AVAILABLE' }))).toContain('AVAILABLE_NOW')
    for (const availability of ['LIMITED', 'UNAVAILABLE', 'VACATION', 'CUSTOM'] as const) {
      expect(earned(metrics({ availability }))).not.toContain('AVAILABLE_NOW')
    }
  })

  it('respects the declared from/until window', () => {
    const tomorrow = new Date(NOW.getTime() + 86_400_000)
    const yesterday = new Date(NOW.getTime() - 86_400_000)
    expect(earned(metrics({ availableFrom: tomorrow }))).not.toContain('AVAILABLE_NOW')
    expect(earned(metrics({ availableUntil: yesterday }))).not.toContain('AVAILABLE_NOW')
    expect(earned(metrics({ availableFrom: yesterday, availableUntil: tomorrow }))).toContain('AVAILABLE_NOW')
  })
})
