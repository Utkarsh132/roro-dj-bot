import { describe, expect, it } from 'vitest'
import { analyseLyrics, countSyllables, estimateBpm } from './lyrics'

describe('countSyllables', () => {
  it('counts vowel groups', () => {
    expect(countSyllables('night')).toBe(1)
    expect(countSyllables('city')).toBe(2)
    expect(countSyllables('remember')).toBe(3)
  })

  it('drops a silent e', () => {
    expect(countSyllables('close')).toBe(1)
    expect(countSyllables('alone')).toBe(2)
  })

  it('never returns zero for a real word', () => {
    expect(countSyllables('a')).toBe(1)
    expect(countSyllables('rhythm')).toBeGreaterThanOrEqual(1)
  })

  it('ignores punctuation and empty input', () => {
    expect(countSyllables('night,')).toBe(1)
    expect(countSyllables('!!!')).toBe(0)
  })
})

describe('estimateBpm', () => {
  it('maps denser lines to faster tempos', () => {
    expect(estimateBpm(3).max).toBeLessThan(estimateBpm(13).min)
  })

  it('always returns a range rather than a single number', () => {
    // A single BPM from a heuristic this rough would be false precision.
    const range = estimateBpm(8)
    expect(range.max).toBeGreaterThan(range.min)
  })
})

describe('analyseLyrics', () => {
  const sparse = `Cold light
Empty room
I stay`

  const dense = `Running through the city with the money in a duffel and I never wanna stop
Every single second of the evening got me chasing after something at the top`

  it('measures structure from the text', () => {
    const result = analyseLyrics(sparse)
    expect(result.lineCount).toBe(3)
    expect(result.syllableCount).toBeGreaterThan(0)
    expect(result.density).toBeGreaterThan(0)
  })

  it('estimates a faster tempo for denser writing', () => {
    expect(analyseLyrics(dense).bpmRange.min).toBeGreaterThan(
      analyseLyrics(sparse).bpmRange.min,
    )
  })

  it('detects a repeated block as the chorus', () => {
    const withChorus = `Verse one here tonight\n\nHold me closer now\n\nAnother verse line\n\nHold me closer now`
    const result = analyseLyrics(withChorus)
    expect(result.sections.some((section) => section.label === 'Chorus')).toBe(true)
    expect(result.repetitionRatio).toBeGreaterThan(0)
  })

  it('honours an explicit [Chorus] marker', () => {
    const result = analyseLyrics(`[Verse]\nsomething\n\n[Chorus]\nsomething else`)
    expect(result.sections.map((s) => s.label)).toContain('Chorus')
  })

  it('names the words that drove a mood, so the result is arguable', () => {
    const result = analyseLyrics('cold shadow empty alone\ndrown in the dark')
    const dark = result.moods.find((mood) => mood.mood === 'Dark')
    expect(dark).toBeDefined()
    expect(dark!.matched.length).toBeGreaterThan(0)
  })

  it('scores a negated mood word against its mood', () => {
    // "not alone" is not a dark line, and treating it as one would be wrong.
    const plain = analyseLyrics('alone alone alone')
    const negated = analyseLyrics('not alone not alone not alone')
    const plainDark = plain.moods.find((m) => m.mood === 'Dark')?.score ?? 0
    const negatedDark = negated.moods.find((m) => m.mood === 'Dark')?.score ?? 0
    expect(negatedDark).toBeLessThan(plainDark)
  })

  it('admits when there is no strong mood signal', () => {
    const result = analyseLyrics('the quantity of the item exceeds the stated allocation limit')
    expect(result.moods.length === 0 || result.moods[0].score < 2).toBe(true)
    expect(result.notes.join(' ')).toMatch(/mood match is weak|No strong mood/)
  })

  it('suggests genres and never returns an empty list', () => {
    expect(analyseLyrics(dense).suggestedGenres.length).toBeGreaterThan(0)
    expect(analyseLyrics(sparse).suggestedGenres.length).toBeGreaterThan(0)
  })

  it('survives empty and whitespace-only input without throwing', () => {
    const empty = analyseLyrics('')
    expect(empty.lineCount).toBe(0)
    expect(empty.density).toBe(0)
    expect(analyseLyrics('   \n  \n ').lineCount).toBe(0)
  })

  it('is deterministic for the same input', () => {
    expect(JSON.stringify(analyseLyrics(dense))).toBe(JSON.stringify(analyseLyrics(dense)))
  })
})
