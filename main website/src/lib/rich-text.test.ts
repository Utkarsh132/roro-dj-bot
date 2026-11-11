import { describe, expect, it } from 'vitest'
import { MAX_HASHTAGS_PER_POST, parseRichText, toSegments } from './rich-text'

describe('parseRichText', () => {
  it('extracts hashtags lowercased, keeping the original casing as a label', () => {
    const result = parseRichText('New one out. #NeoSoul #Berlin')
    expect(result.hashtags).toEqual(['neosoul', 'berlin'])
    expect(result.labels.neosoul).toBe('NeoSoul')
  })

  it('deduplicates repeats and keeps first-seen order', () => {
    const result = parseRichText('#dub #ambient #DUB')
    expect(result.hashtags).toEqual(['dub', 'ambient'])
  })

  it('ignores tags that start with a digit', () => {
    // "#2026" is a year, not a topic; indexing it adds only noise.
    expect(parseRichText('out in #2026 #techno').hashtags).toEqual(['techno'])
  })

  it('caps how many tags one post can create', () => {
    const many = Array.from({ length: 30 }, (_, i) => `#tag${i}`).join(' ')
    expect(parseRichText(many).hashtags).toHaveLength(MAX_HASHTAGS_PER_POST)
  })

  it('normalises mentioned handles the same way the handle column does', () => {
    const result = parseRichText('shout to @Nova.Sound and @miravale')
    expect(result.handles).toEqual(['novasound', 'miravale'])
  })

  it('ignores mentions too short to be a real handle', () => {
    expect(parseRichText('@ab is not a handle').handles).toEqual([])
  })

  it('handles empty and missing input', () => {
    expect(parseRichText(null).hashtags).toEqual([])
    expect(parseRichText('').handles).toEqual([])
  })
})

describe('toSegments', () => {
  it('splits text around hashtags and mentions', () => {
    const segments = toSegments('hey @miravale try #dub')
    expect(segments.map((s) => s.kind)).toEqual(['text', 'mention', 'text', 'hashtag'])
    expect(segments[1]).toMatchObject({ kind: 'mention', handle: 'miravale' })
    expect(segments[3]).toMatchObject({ kind: 'hashtag', tag: 'dub' })
  })

  it('reassembles to exactly the original text', () => {
    // A renderer that drops or duplicates characters would silently corrupt
    // what someone wrote, which is worse than failing loudly.
    const input = 'check https://example.com/x #ambient with @novasound !'
    expect(toSegments(input).map((s) => s.value).join('')).toBe(input)
  })

  it('does not treat a fragment inside a URL as a hashtag', () => {
    const segments = toSegments('see https://example.com/a#section now')
    expect(segments.some((s) => s.kind === 'hashtag')).toBe(false)
    expect(segments.some((s) => s.kind === 'link')).toBe(true)
  })

  it('only linkifies http and https', () => {
    // javascript: and data: URLs are the obvious injection vector.
    const segments = toSegments('javascript:alert(1) and data:text/html,x')
    expect(segments.every((s) => s.kind === 'text')).toBe(true)
  })

  it('drops trailing punctuation from a link', () => {
    const segments = toSegments('here: https://example.com/track.')
    const link = segments.find((s) => s.kind === 'link')
    expect(link?.value).toBe('https://example.com/track')
  })

  it('returns nothing for empty input', () => {
    expect(toSegments('')).toEqual([])
  })
})
