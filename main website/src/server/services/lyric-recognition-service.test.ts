import { describe, expect, it } from 'vitest'
import { analyseLyrics } from '@/lib/lyrics'
import { buildRecognition } from './lyric-recognition-service'
import { buildBeatQuery, rankBeatVideos } from './youtube-beat-service'
import { parseIso8601Duration } from '@/lib/youtube'

const LYRICS = `Cold light through the blinds again
I keep the radio low
You said you'd call me when it landed
That was a month ago`

const analysis = analyseLyrics(LYRICS)

describe('buildRecognition', () => {
  it('normalises a well-formed model answer', () => {
    const result = buildRecognition(
      {
        language: 'German',
        summary: 'Waiting on a call that never came.',
        moods: ['Melancholic', 'melancholic'],
        themes: ['longing'],
        genres: ['R&B'],
        vocalStyle: 'sung',
        bpmMin: 80,
        bpmMax: 95,
        searchKeywords: ['late night'],
        origin: { verdict: 'original', confidence: 0.1, note: 'Reads as original.' },
      },
      analysis,
    )

    expect(result.language).toBe('German')
    expect(result.moods).toEqual(['melancholic'])
    expect(result.vocalStyle).toBe('sung')
    expect(result.bpmRange).toEqual({ min: 80, max: 95 })
  })

  it('falls back to the counted reading when the model omits fields', () => {
    const result = buildRecognition({}, analysis)

    expect(result.bpmRange).toEqual(analysis.bpmRange)
    expect(result.language).toBe('Unknown')
    expect(result.origin.verdict).toBe('original')
  })

  it('treats an unrecognised verdict as original', () => {
    // A parsing slip must never be able to tell a writer their own words are
    // someone else's.
    const result = buildRecognition({ origin: { verdict: 'plagiarised!' } }, analysis)
    expect(result.origin.verdict).toBe('original')
  })

  it('only names a song when the verdict says one was recognised', () => {
    const named = buildRecognition(
      { origin: { verdict: 'likely-existing', title: 'Song', artist: 'Someone', confidence: 85 } },
      analysis,
    )
    expect(named.origin.title).toBe('Song')
    expect(named.origin.confidence).toBeCloseTo(0.85)

    const unsure = buildRecognition(
      { origin: { verdict: 'uncertain', title: 'Song', artist: 'Someone' } },
      analysis,
    )
    expect(unsure.origin.title).toBeNull()
    expect(unsure.origin.artist).toBeNull()
  })

  it('reports a tempo disagreement instead of averaging it away', () => {
    const result = buildRecognition({ bpmMin: 180, bpmMax: 190 }, analysis)
    expect(result.disagreements.some((line) => line.startsWith('Tempo:'))).toBe(true)
  })

  it('survives a model that answers with the wrong types', () => {
    const result = buildRecognition({ moods: 'dark, cold', bpmMin: '90', bpmMax: '110' }, analysis)
    expect(result.moods).toEqual(['dark', 'cold'])
    expect(result.bpmRange).toEqual({ min: 90, max: 110 })
  })

  it('clamps a nonsense tempo into a playable range', () => {
    const result = buildRecognition({ bpmMin: 2, bpmMax: 9000 }, analysis)
    expect(result.bpmRange.min).toBe(40)
    expect(result.bpmRange.max).toBe(200)
  })
})

describe('buildBeatQuery', () => {
  it('always asks for an instrumental, not a song', () => {
    expect(buildBeatQuery({ analysis, recognition: null })).toContain('type beat')
  })

  it('includes a tempo drawn from the reading', () => {
    expect(buildBeatQuery({ analysis, recognition: null })).toMatch(/\d+ bpm/)
  })

  it('uses the German scene term for German rap', () => {
    const recognition = buildRecognition(
      { language: 'German', vocalStyle: 'rapped', genres: ['drill'], moods: ['dark'] },
      analysis,
    )
    expect(buildBeatQuery({ analysis, recognition })).toContain('deutschrap')
  })

  it('does not add the German term for a German sung lyric', () => {
    const recognition = buildRecognition({ language: 'German', vocalStyle: 'sung' }, analysis)
    expect(buildBeatQuery({ analysis, recognition })).not.toContain('deutschrap')
  })
})

describe('rankBeatVideos', () => {
  const video = (overrides: Partial<Parameters<typeof rankBeatVideos>[0][number]>) => ({
    videoId: 'a'.repeat(11),
    title: 'Untitled',
    channelId: 'c',
    channelTitle: 'Channel',
    url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa',
    thumbnailUrl: null,
    publishedAt: '2026-01-01T00:00:00Z',
    durationSeconds: 180,
    viewCount: 1000,
    ...overrides,
  })

  it('drops anything it cannot state a reason for', () => {
    const ranked = rankBeatVideos([video({ title: 'Some random upload' })], {
      analysis,
      recognition: null,
    })
    expect(ranked).toEqual([])
  })

  it('ranks a titled instrumental above a reaction video', () => {
    const ranked = rankBeatVideos(
      [
        video({ videoId: 'b'.repeat(11), title: 'Reaction to a type beat' }),
        video({ title: 'Melancholic Type Beat - 90 BPM' }),
      ],
      { analysis, recognition: null },
    )
    expect(ranked[0]?.title).toBe('Melancholic Type Beat - 90 BPM')
  })

  it('rejects hour-long compilations', () => {
    const ranked = rankBeatVideos(
      [video({ title: '1 HOUR of type beats', durationSeconds: 3600 })],
      { analysis, recognition: null },
    )
    expect(ranked).toEqual([])
  })
})

describe('parseIso8601Duration', () => {
  it('reads the shapes YouTube returns', () => {
    expect(parseIso8601Duration('PT58S')).toBe(58)
    expect(parseIso8601Duration('PT4M13S')).toBe(253)
    expect(parseIso8601Duration('PT1H2M')).toBe(3720)
  })

  it('returns null for anything else', () => {
    expect(parseIso8601Duration('4:13')).toBeNull()
  })
})
