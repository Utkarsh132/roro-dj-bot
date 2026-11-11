import { describe, expect, it } from 'vitest'
import {
  PLAY_COOLDOWN_MS,
  PLAY_MIN_SECONDS,
  TRENDING_HALF_LIFE_HOURS,
  TRENDING_MAX_PLAYS_PER_LISTENER,
  TRENDING_WEIGHTS,
  computeTrendingScore,
  decidePlay,
  requiredListenSeconds,
} from './play-service'

const NOW = new Date('2026-08-12T12:00:00.000Z')
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000)
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000)

function decide(overrides: Partial<Parameters<typeof decidePlay>[0]> = {}) {
  return decidePlay({
    secondsPlayed: 45,
    trackDurationSeconds: 200,
    lastEligiblePlayAt: null,
    hasPriorEligiblePlay: false,
    now: NOW,
    ...overrides,
  })
}

describe('requiredListenSeconds', () => {
  it('caps the threshold at 30 seconds for a normal-length track', () => {
    expect(requiredListenSeconds(200)).toBe(PLAY_MIN_SECONDS)
    expect(requiredListenSeconds(60)).toBe(PLAY_MIN_SECONDS)
  })

  it('uses half the track when that is shorter than 30 seconds', () => {
    expect(requiredListenSeconds(40)).toBe(20)
    expect(requiredListenSeconds(10)).toBe(5)
  })

  it('falls back to the strict threshold when the duration is unknown', () => {
    expect(requiredListenSeconds(null)).toBe(PLAY_MIN_SECONDS)
    expect(requiredListenSeconds(0)).toBe(PLAY_MIN_SECONDS)
    expect(requiredListenSeconds(Number.NaN)).toBe(PLAY_MIN_SECONDS)
  })
})

describe('decidePlay — listening threshold', () => {
  it('rejects a skim of a long track', () => {
    const decision = decide({ secondsPlayed: 29.9 })
    expect(decision.isEligible).toBe(false)
    expect(decision.rejectReason).toBe('TOO_SHORT')
  })

  it('accepts exactly the threshold', () => {
    expect(decide({ secondsPlayed: 30 }).isEligible).toBe(true)
  })

  it('accepts half of a short track', () => {
    const decision = decide({ secondsPlayed: 6, trackDurationSeconds: 12 })
    expect(decision.isEligible).toBe(true)
  })

  it('still rejects less than half of a short track', () => {
    const decision = decide({ secondsPlayed: 5.9, trackDurationSeconds: 12 })
    expect(decision.rejectReason).toBe('TOO_SHORT')
  })

  it('requires the full 30 seconds when the duration is unknown', () => {
    expect(decide({ secondsPlayed: 20, trackDurationSeconds: null }).rejectReason).toBe('TOO_SHORT')
    expect(decide({ secondsPlayed: 31, trackDurationSeconds: null }).isEligible).toBe(true)
  })

  it('clamps a listening time that exceeds the track', () => {
    const decision = decide({ secondsPlayed: 9_999, trackDurationSeconds: 200 })
    expect(decision.secondsCounted).toBeCloseTo(204, 6)
    expect(decision.isEligible).toBe(true)
  })

  it('refuses nonsense durations', () => {
    expect(decide({ secondsPlayed: -5 }).rejectReason).toBe('INVALID_DURATION')
    expect(decide({ secondsPlayed: Number.NaN }).rejectReason).toBe('INVALID_DURATION')
    expect(decide({ secondsPlayed: Number.POSITIVE_INFINITY }).rejectReason).toBe('INVALID_DURATION')
  })
})

describe('decidePlay — deduplication', () => {
  it('rejects a second play from the same listener inside the cooldown', () => {
    const decision = decide({
      lastEligiblePlayAt: minutesAgo(59),
      hasPriorEligiblePlay: true,
    })
    expect(decision.isEligible).toBe(false)
    expect(decision.rejectReason).toBe('COOLDOWN')
    // The attempt is still describable, so it can be persisted rather than dropped.
    expect(decision.secondsCounted).toBeGreaterThan(0)
  })

  it('accepts again once the cooldown has elapsed', () => {
    const decision = decide({
      lastEligiblePlayAt: new Date(NOW.getTime() - PLAY_COOLDOWN_MS),
      hasPriorEligiblePlay: true,
    })
    expect(decision.isEligible).toBe(true)
    expect(decision.isUnique).toBe(false)
  })

  it('rejects a whole burst of replays from one listener', () => {
    let lastEligibleAt: Date | null = null
    const results = [0, 1, 2, 3, 4].map((index) => {
      const at = new Date(NOW.getTime() + index * 60_000)
      const decision = decidePlay({
        secondsPlayed: 60,
        trackDurationSeconds: 200,
        lastEligiblePlayAt: lastEligibleAt,
        hasPriorEligiblePlay: lastEligibleAt !== null,
        now: at,
      })
      if (decision.isEligible) lastEligibleAt = at
      return decision
    })
    expect(results.filter((decision) => decision.isEligible)).toHaveLength(1)
    expect(results.slice(1).every((decision) => decision.rejectReason === 'COOLDOWN')).toBe(true)
  })

  it('reports the length rule before the cooldown rule', () => {
    const decision = decide({
      secondsPlayed: 2,
      lastEligiblePlayAt: minutesAgo(1),
      hasPriorEligiblePlay: true,
    })
    expect(decision.rejectReason).toBe('TOO_SHORT')
  })
})

describe('decidePlay — uniqueness', () => {
  it('marks a listener’s first eligible play unique', () => {
    expect(decide().isUnique).toBe(true)
  })

  it('never marks a later play unique, however long ago the first was', () => {
    const decision = decide({ lastEligiblePlayAt: hoursAgo(5_000), hasPriorEligiblePlay: true })
    expect(decision.isEligible).toBe(true)
    expect(decision.isUnique).toBe(false)
  })

  it('never marks a rejected play unique', () => {
    expect(decide({ secondsPlayed: 1 }).isUnique).toBe(false)
  })
})

describe('computeTrendingScore', () => {
  const empty = { plays: [], saves: [], purchases: [] }

  it('is zero without activity', () => {
    expect(computeTrendingScore(empty, { now: NOW })).toBe(0)
  })

  it('halves a play’s contribution after one half-life', () => {
    const fresh = computeTrendingScore(
      { ...empty, plays: [{ listenerKey: 'a', at: NOW }] },
      { now: NOW },
    )
    const aged = computeTrendingScore(
      { ...empty, plays: [{ listenerKey: 'a', at: hoursAgo(TRENDING_HALF_LIFE_HOURS) }] },
      { now: NOW },
    )
    expect(fresh).toBeCloseTo(TRENDING_WEIGHTS.play, 6)
    expect(aged).toBeCloseTo(TRENDING_WEIGHTS.play / 2, 6)
  })

  it('decays monotonically, so a score is never a running total', () => {
    const scores = [0, 24, 72, 240, 720].map((hours) =>
      computeTrendingScore({ ...empty, plays: [{ listenerKey: 'a', at: hoursAgo(hours) }] }, { now: NOW }),
    )
    for (let i = 1; i < scores.length; i += 1) expect(scores[i]).toBeLessThan(scores[i - 1])
    expect(scores.at(-1)).toBeLessThan(0.01)
  })

  it('weights purchases above saves above plays', () => {
    const at = NOW
    const play = computeTrendingScore({ ...empty, plays: [{ listenerKey: 'a', at }] }, { now: NOW })
    const save = computeTrendingScore({ ...empty, saves: [{ at }] }, { now: NOW })
    const purchase = computeTrendingScore({ ...empty, purchases: [{ at }] }, { now: NOW })
    expect(save).toBeGreaterThan(play)
    expect(purchase).toBeGreaterThan(save)
  })

  it('caps how far one listener can push a track', () => {
    const spam = Array.from({ length: 500 }, (_, i) => ({ listenerKey: 'bot', at: hoursAgo(i * 0.1) }))
    const capped = computeTrendingScore({ ...empty, plays: spam }, { now: NOW })
    expect(capped).toBeLessThanOrEqual(TRENDING_MAX_PLAYS_PER_LISTENER * TRENDING_WEIGHTS.play)
  })

  it('values breadth of listeners over repetition by one', () => {
    const now = NOW
    const oneListener = computeTrendingScore(
      { ...empty, plays: Array.from({ length: 20 }, () => ({ listenerKey: 'bot', at: now })) },
      { now: NOW },
    )
    const manyListeners = computeTrendingScore(
      { ...empty, plays: Array.from({ length: 20 }, (_, i) => ({ listenerKey: `l${i}`, at: now })) },
      { now: NOW },
    )
    expect(manyListeners).toBeGreaterThan(oneListener * 5)
  })

  it('keeps a listener’s most recent plays when capping', () => {
    const score = computeTrendingScore(
      {
        ...empty,
        plays: [
          { listenerKey: 'a', at: hoursAgo(1_000) },
          { listenerKey: 'a', at: hoursAgo(1_001) },
          { listenerKey: 'a', at: hoursAgo(1_002) },
          { listenerKey: 'a', at: NOW },
        ],
      },
      { now: NOW },
    )
    expect(score).toBeCloseTo(TRENDING_WEIGHTS.play, 3)
  })

  it('does not reward timestamps from the future', () => {
    const future = new Date(NOW.getTime() + 10 * 3_600_000)
    const score = computeTrendingScore({ ...empty, plays: [{ listenerKey: 'a', at: future }] }, { now: NOW })
    expect(score).toBeCloseTo(TRENDING_WEIGHTS.play, 6)
  })
})
