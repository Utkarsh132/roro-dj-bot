import { describe, expect, it } from 'vitest'
import { PUBLISHING_PLATFORM_FEE_BPS, planAllocation } from './publishing-service'
import {
  formatIsrc,
  formatIswc,
  isValidIswc,
  normaliseIsrc,
  normaliseIswc,
} from '@/lib/publishing/identifiers'
import { royaltyLineSchema } from '@/lib/publishing/schemas'
import { parseRoyaltyPeriod } from '@/lib/publishing/period'

type Holder = Parameters<typeof planAllocation>[1][number]

const holder = (overrides: Partial<Holder> & { id: string }): Holder => ({
  userId: null,
  externalName: null,
  publishingShareBps: 0,
  pro: null,
  ...overrides,
})

describe('planAllocation', () => {
  it('takes exactly 15% and leaves the rest', () => {
    const plan = planAllocation(150_000, [
      holder({ id: 'a', userId: 'u1', publishingShareBps: 10_000 }),
    ])

    expect(PUBLISHING_PLATFORM_FEE_BPS).toBe(1_500)
    expect(plan.platformFeeMinor).toBe(22_500)
    expect(plan.netMinor).toBe(127_500)
    expect(plan.lines[0].amountMinor).toBe(127_500)
  })

  it('conserves every cent across an uneven three-way split', () => {
    // 100 cents gross → 15 fee → 85 net, which does not divide by three.
    const plan = planAllocation(100, [
      holder({ id: 'a', userId: 'u1', publishingShareBps: 3_334 }),
      holder({ id: 'b', userId: 'u2', publishingShareBps: 3_333 }),
      holder({ id: 'c', userId: 'u3', publishingShareBps: 3_333 }),
    ])

    expect(plan.netMinor).toBe(85)
    const distributed = plan.lines.reduce((total, line) => total + line.amountMinor, 0)
    expect(distributed).toBe(plan.netMinor)
    // Largest remainder first: nobody silently loses the odd cent.
    expect(plan.lines.map((line) => line.amountMinor).sort()).toEqual([28, 28, 29])
  })

  it('never loses or invents a cent across many awkward amounts', () => {
    const holders = [
      holder({ id: 'a', userId: 'u1', publishingShareBps: 5_000 }),
      holder({ id: 'b', userId: 'u2', publishingShareBps: 3_333 }),
      holder({ id: 'c', externalName: 'Outside writer', publishingShareBps: 1_667 }),
    ]

    for (let gross = 1; gross <= 500; gross += 1) {
      const plan = planAllocation(gross, holders)
      const distributed = plan.lines.reduce((total, line) => total + line.amountMinor, 0)
      expect(distributed).toBe(plan.netMinor)
      expect(plan.platformFeeMinor + plan.netMinor).toBe(gross)
    }
  })

  it('escrows the share of a writer with no RORO account', () => {
    const plan = planAllocation(10_000, [
      holder({ id: 'a', userId: 'u1', publishingShareBps: 6_000 }),
      holder({ id: 'b', externalName: 'Outside writer', publishingShareBps: 4_000 }),
    ])

    const external = plan.lines.find((line) => line.externalName === 'Outside writer')
    expect(external?.state).toBe('UNCLAIMED_ESCROW')
    expect(plan.unclaimedMinor).toBe(external?.amountMinor)
    // Escrowed money is not quietly absorbed as platform revenue.
    expect(plan.platformFeeMinor).toBe(1_500)
  })

  it('holds a GEMA member share for reconciliation instead of paying it', () => {
    const plan = planAllocation(10_000, [
      holder({ id: 'a', userId: 'u1', publishingShareBps: 5_000, pro: 'GEMA' }),
      holder({ id: 'b', userId: 'u2', publishingShareBps: 5_000, pro: 'ASCAP' }),
    ])

    expect(plan.lines[0].state).toBe('SOCIETY_ADMINISTERED')
    expect(plan.lines[1].state).toBe('PAYABLE')
    // Recorded in full — the writer is owed it either way.
    expect(plan.lines[0].amountMinor).toBe(4_250)
    // Society-administered money is not part of the unclaimed pool.
    expect(plan.unclaimedMinor).toBe(0)
  })

  it('handles a zero-value statement line without dividing by zero', () => {
    const plan = planAllocation(0, [
      holder({ id: 'a', userId: 'u1', publishingShareBps: 10_000 }),
    ])
    expect(plan.netMinor).toBe(0)
    expect(plan.lines[0].amountMinor).toBe(0)
  })
})

describe('identifiers', () => {
  it('normalises an ISWC however it is punctuated', () => {
    expect(normaliseIswc('T-302.193.854-2')).toBe('T3021938542')
    expect(normaliseIswc('t 302193854 2')).toBe('T3021938542')
    expect(normaliseIswc('T3021938542')).toBe('T3021938542')
  })

  it('rejects things that are not ISWCs', () => {
    expect(normaliseIswc('DEA872400122')).toBeNull()
    expect(normaliseIswc('T-302.193.854')).toBeNull()
    expect(normaliseIswc(null)).toBeNull()
  })

  it('round-trips ISWC formatting', () => {
    expect(formatIswc('T3021938542')).toBe('T-302.193.854-2')
  })

  it('catches a transposition via the check digit', () => {
    // Built from the documented algorithm rather than an external source, so
    // this asserts the property (a transposition is caught), not a ground truth.
    const good = 'T3021938541'
    expect(isValidIswc(good)).toBe(true)
    expect(isValidIswc('T3201938541')).toBe(false)
  })

  it('normalises and formats an ISRC', () => {
    expect(normaliseIsrc('DE-A87-24-00122')).toBe('DEA872400122')
    expect(formatIsrc('DEA872400122')).toBe('DE-A87-24-00122')
    // An ISWC is not an ISRC, and vice versa.
    expect(normaliseIsrc('T3021938542')).toBeNull()
  })
})

describe('royaltyLineSchema', () => {
  const base = {
    externalId: 'line-1',
    period: 'Q3-2026',
    grossMinor: 150_000,
    currency: 'EUR' as const,
  }

  it('accepts a line identified by ISWC', () => {
    const parsed = royaltyLineSchema.parse({ ...base, iswc: 'T-302.193.854-2' })
    expect(parsed.iswc).toBe('T3021938542')
  })

  it('refuses a line with no identifier at all', () => {
    expect(royaltyLineSchema.safeParse(base).success).toBe(false)
  })

  it('refuses decimal money', () => {
    expect(
      royaltyLineSchema.safeParse({ ...base, grossMinor: 1500.5, iswc: 'T-302.193.854-2' }).success,
    ).toBe(false)
  })

  it('refuses unknown keys rather than ignoring them', () => {
    expect(
      royaltyLineSchema.safeParse({ ...base, iswc: 'T-302.193.854-2', gross_amount_usd: 1500 })
        .success,
    ).toBe(false)
  })
})

describe('parseRoyaltyPeriod', () => {
  it('reads the quarter labels a network actually sends', () => {
    expect(parseRoyaltyPeriod('Q3-2026')?.label).toBe('Q3-2026')
    expect(parseRoyaltyPeriod('2026-Q3')?.label).toBe('Q3-2026')
    expect(parseRoyaltyPeriod('q3 2026')?.label).toBe('Q3-2026')
  })

  it('places Q3 2026 on July–October in UTC', () => {
    const period = parseRoyaltyPeriod('Q3-2026')
    expect(period?.start.toISOString()).toBe('2026-07-01T00:00:00.000Z')
    // Exclusive end, so adjacent quarters do not overlap by one instant.
    expect(period?.end.toISOString()).toBe('2026-10-01T00:00:00.000Z')
  })

  it('leaves no gap and no overlap between adjacent quarters', () => {
    const q3 = parseRoyaltyPeriod('Q3-2026')!
    const q4 = parseRoyaltyPeriod('Q4-2026')!
    expect(q3.end.getTime()).toBe(q4.start.getTime())
    // The overlap predicate payout-service uses must not fire on neighbours.
    expect(q3.start < q4.end && q3.end > q4.start).toBe(false)
  })

  it('handles a month and a year', () => {
    expect(parseRoyaltyPeriod('2026-09')?.end.toISOString()).toBe('2026-10-01T00:00:00.000Z')
    expect(parseRoyaltyPeriod('2026')?.end.toISOString()).toBe('2027-01-01T00:00:00.000Z')
  })

  it('returns null rather than guessing at nonsense', () => {
    expect(parseRoyaltyPeriod('third quarter')).toBeNull()
    expect(parseRoyaltyPeriod('Q5-2026')).toBeNull()
    expect(parseRoyaltyPeriod('')).toBeNull()
  })
})
