import { normalizeHandle } from './handles'

/**
 * Hashtags and mentions in user-written text.
 *
 * Parsing lives here, away from React and Prisma, because the same rules have
 * to hold in three places: when a post is saved (to create the rows), when it is
 * rendered (to link the right spans), and in tests. Two implementations that
 * drift apart would mean a post whose visible links do not match the mentions
 * that were actually notified.
 *
 * Nothing here produces HTML. It returns segments for the renderer to build
 * elements from, so a post body can never inject markup.
 */

/** Bounded so a wall of hashes cannot create thousands of rows from one post. */
export const MAX_HASHTAGS_PER_POST = 12
export const MAX_MENTIONS_PER_POST = 12
export const MAX_TAG_LENGTH = 40

// A tag must start with a letter: `#1` and `#2026` are almost always a date or
// a track number rather than a topic, and indexing them adds only noise.
const HASHTAG_PATTERN = /#([a-zA-Z][a-zA-Z0-9_]{0,39})/g
const MENTION_PATTERN = /@([a-zA-Z0-9._-]{3,30})/g

export interface ParsedText {
  /** Lowercased tags, deduplicated, in first-seen order. */
  hashtags: string[]
  /** Normalised handles, deduplicated, in first-seen order. */
  handles: string[]
  /** Original casing of each tag, keyed by its lowercased form. */
  labels: Record<string, string>
}

export function parseRichText(input: string | null | undefined): ParsedText {
  const text = input ?? ''
  const hashtags: string[] = []
  const handles: string[] = []
  const labels: Record<string, string> = {}

  for (const match of text.matchAll(HASHTAG_PATTERN)) {
    const label = match[1]
    const tag = label.toLowerCase()
    if (tag.length > MAX_TAG_LENGTH) continue
    if (!hashtags.includes(tag) && hashtags.length < MAX_HASHTAGS_PER_POST) {
      hashtags.push(tag)
      labels[tag] = label
    }
  }

  for (const match of text.matchAll(MENTION_PATTERN)) {
    const handle = normalizeHandle(match[1])
    if (handle.length < 3) continue
    if (!handles.includes(handle) && handles.length < MAX_MENTIONS_PER_POST) {
      handles.push(handle)
    }
  }

  return { hashtags, handles, labels }
}

export type Segment =
  | { kind: 'text'; value: string }
  | { kind: 'hashtag'; value: string; tag: string }
  | { kind: 'mention'; value: string; handle: string }
  | { kind: 'link'; value: string; href: string }

// Bare URLs, so a pasted link becomes clickable. Deliberately http(s) only —
// javascript: and data: URLs are the obvious injection vector here.
const URL_PATTERN = /https?:\/\/[^\s<>"']{4,300}/g

/**
 * Split text into renderable segments.
 *
 * All three patterns are matched in one pass over the string, then sorted by
 * position, so overlapping matches cannot produce duplicated or dropped text.
 */
export function toSegments(input: string | null | undefined): Segment[] {
  const text = input ?? ''
  if (text.length === 0) return []

  interface Hit {
    start: number
    end: number
    segment: Segment
  }

  const hits: Hit[] = []

  for (const match of text.matchAll(URL_PATTERN)) {
    if (match.index === undefined) continue
    // Trailing punctuation is almost never part of the URL a person meant.
    const raw = match[0].replace(/[.,!?)\]]+$/, '')
    hits.push({
      start: match.index,
      end: match.index + raw.length,
      segment: { kind: 'link', value: raw, href: raw },
    })
  }

  for (const match of text.matchAll(HASHTAG_PATTERN)) {
    if (match.index === undefined) continue
    const tag = match[1].toLowerCase()
    if (tag.length > MAX_TAG_LENGTH) continue
    hits.push({
      start: match.index,
      end: match.index + match[0].length,
      segment: { kind: 'hashtag', value: match[0], tag },
    })
  }

  for (const match of text.matchAll(MENTION_PATTERN)) {
    if (match.index === undefined) continue
    const handle = normalizeHandle(match[1])
    if (handle.length < 3) continue
    hits.push({
      start: match.index,
      end: match.index + match[0].length,
      segment: { kind: 'mention', value: match[0], handle },
    })
  }

  hits.sort((a, b) => a.start - b.start)

  const segments: Segment[] = []
  let cursor = 0

  for (const hit of hits) {
    // A hashtag inside a URL is part of the URL, not a topic — the first match
    // to claim a span wins, and later overlaps are skipped.
    if (hit.start < cursor) continue
    if (hit.start > cursor) {
      segments.push({ kind: 'text', value: text.slice(cursor, hit.start) })
    }
    segments.push(hit.segment)
    cursor = hit.end
  }

  if (cursor < text.length) {
    segments.push({ kind: 'text', value: text.slice(cursor) })
  }

  return segments
}
