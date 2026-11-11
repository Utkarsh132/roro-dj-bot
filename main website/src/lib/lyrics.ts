/**
 * Lyric analysis.
 *
 * Deterministic linguistics, not a model. Every signal here is something the
 * text actually contains — syllable density, line structure, repetition, and
 * word matches against explicit lexicons — so a match can always be explained
 * in a sentence rather than gestured at as "the AI decided".
 *
 * This is written to be honest about its own limits: it estimates a *range* for
 * tempo, and it says which words drove a mood rather than asserting a feeling.
 */

// ---------------------------------------------------------------------------
// Syllables
// ---------------------------------------------------------------------------

const VOWEL_GROUP = /[aeiouy]+/g
const SILENT_E = /[^aeiou]e$/

/**
 * Count syllables in one word.
 *
 * Vowel-group counting with a silent-e correction. It is approximate — English
 * spelling is not phonetic — but it is stable, needs no dictionary, and the
 * error averages out across a whole lyric, which is the level we use it at.
 */
export function countSyllables(word: string): number {
  const clean = word.toLowerCase().replace(/[^a-z]/g, '')
  if (clean.length === 0) return 0
  if (clean.length <= 3) return 1

  const groups = clean.match(VOWEL_GROUP)?.length ?? 0
  const adjusted = SILENT_E.test(clean) ? groups - 1 : groups
  return Math.max(1, adjusted)
}

export function countLineSyllables(line: string): number {
  return line
    .split(/\s+/)
    .filter(Boolean)
    .reduce((total, word) => total + countSyllables(word), 0)
}

// ---------------------------------------------------------------------------
// Lexicons
// ---------------------------------------------------------------------------

/**
 * Mood words. Deliberately small and legible rather than a big opaque list:
 * every entry is here because someone can look at it and agree or disagree.
 */
const MOOD_LEXICON: Record<string, readonly string[]> = {
  Dark: ['dark', 'shadow', 'cold', 'alone', 'ghost', 'empty', 'numb', 'black', 'sink', 'drown', 'bleed', 'ache'],
  Melancholic: ['miss', 'gone', 'rain', 'tired', 'goodbye', 'memory', 'used', 'lost', 'over', 'fade', 'quiet', 'slow'],
  Euphoric: ['high', 'alive', 'fly', 'light', 'glow', 'burn', 'dance', 'forever', 'run', 'wild', 'gold', 'shine'],
  Warm: ['home', 'hold', 'close', 'skin', 'soft', 'stay', 'warm', 'honey', 'sweet', 'slow', 'love', 'hand'],
  Driving: ['go', 'move', 'faster', 'drive', 'chase', 'push', 'never', 'stop', 'race', 'street', 'engine', 'now'],
  Brooding: ['think', 'again', 'wonder', 'maybe', 'silence', 'heavy', 'weight', 'still', 'wait', 'question'],
  Intimate: ['whisper', 'breath', 'closer', 'bed', 'touch', 'secret', 'only', 'us', 'body', 'lips', 'night'],
  Playful: ['baby', 'yeah', 'party', 'money', 'shot', 'crazy', 'fun', 'game', 'lucky', 'smile'],
}

/** Theme words, used to explain a match rather than to score it. */
const THEME_LEXICON: Record<string, readonly string[]> = {
  heartbreak: ['heart', 'broke', 'leave', 'left', 'cry', 'tears', 'apart', 'goodbye', 'hurt'],
  nightlife: ['club', 'night', 'floor', 'lights', 'dance', 'bass', 'late', 'bar', 'crowd'],
  city: ['city', 'street', 'concrete', 'train', 'block', 'downtown', 'traffic', 'neon'],
  longing: ['want', 'need', 'wish', 'waiting', 'someday', 'closer', 'miss'],
  defiance: ['won', 'fight', 'stand', 'against', 'own', 'mine', 'never', 'enough'],
  faith: ['pray', 'soul', 'heaven', 'angel', 'save', 'sin', 'light'],
  money: ['money', 'paid', 'rich', 'bag', 'work', 'grind', 'hustle'],
}

const NEGATORS = new Set(['not', 'no', "don't", 'dont', 'never', 'without'])

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

export interface LyricSection {
  label: 'Verse' | 'Chorus' | 'Bridge' | 'Hook' | 'Section'
  lines: string[]
  /** Average syllables per line — the main driver of the tempo estimate. */
  density: number
}

export interface MoodScore {
  mood: string
  score: number
  /** The words that put it there, so the result is arguable. */
  matched: string[]
}

export interface LyricAnalysis {
  lineCount: number
  wordCount: number
  syllableCount: number
  /** Mean syllables per non-empty line. */
  density: number
  /** Share of lines that repeat — high repetition suggests a hook. */
  repetitionRatio: number
  sections: LyricSection[]
  moods: MoodScore[]
  themes: string[]
  /** Inclusive tempo range. A single BPM would be a false precision. */
  bpmRange: { min: number; max: number }
  /** Genres worth trying, most likely first. */
  suggestedGenres: string[]
  /** Plain-language notes explaining what drove the numbers. */
  notes: string[]
}

export const MIN_LYRIC_LENGTH = 40
export const MAX_LYRIC_LENGTH = 8000

function detectLabel(block: string[], index: number, repeatedBlocks: Set<string>): LyricSection['label'] {
  const joined = block.join('\n').toLowerCase()
  const explicit = /^\s*\[?(chorus|hook|verse|bridge|refrain)\]?\s*$/im.exec(block[0] ?? '')
  if (explicit) {
    const word = explicit[1].toLowerCase()
    if (word === 'chorus' || word === 'refrain') return 'Chorus'
    if (word === 'hook') return 'Hook'
    if (word === 'bridge') return 'Bridge'
    return 'Verse'
  }
  // A block that appears more than once is almost always the chorus.
  if (repeatedBlocks.has(joined)) return 'Chorus'
  return index === 0 ? 'Verse' : 'Section'
}

/**
 * Estimate a tempo range from syllable density.
 *
 * The reasoning: a line is roughly a bar. Dense lines mean more syllables per
 * bar, which performers usually reach by taking a faster tempo or a busier
 * flow. It is a heuristic, and the returned range is wide on purpose.
 */
export function estimateBpm(density: number): { min: number; max: number } {
  if (density <= 4) return { min: 60, max: 80 }
  if (density <= 6) return { min: 70, max: 92 }
  if (density <= 8) return { min: 84, max: 104 }
  if (density <= 11) return { min: 96, max: 124 }
  if (density <= 14) return { min: 120, max: 142 }
  return { min: 136, max: 160 }
}

function genresFor(moods: MoodScore[], density: number): string[] {
  const top = moods[0]?.mood
  const suggestions: string[] = []

  if (density >= 12) suggestions.push('Drill', 'Trap', 'Hip-Hop')
  else if (density >= 9) suggestions.push('Hip-Hop', 'Garage', 'Afrobeats')
  else if (density >= 6) suggestions.push('R&B', 'Neo-Soul', 'Afrobeats')
  else suggestions.push('Ambient', 'Downtempo', 'Soul')

  if (top === 'Euphoric' || top === 'Driving') suggestions.unshift('House', 'Techno')
  if (top === 'Intimate' || top === 'Warm') suggestions.unshift('R&B', 'Neo-Soul')
  if (top === 'Dark' || top === 'Brooding') suggestions.unshift('Techno', 'Drill')

  return [...new Set(suggestions)].slice(0, 5)
}

export function analyseLyrics(input: string): LyricAnalysis {
  const text = input.slice(0, MAX_LYRIC_LENGTH)
  const rawLines = text.split(/\r?\n/)
  const lines = rawLines.map((line) => line.trim()).filter((line) => line.length > 0)

  const words = text.toLowerCase().match(/[a-z']+/g) ?? []
  const syllableCount = lines.reduce((total, line) => total + countLineSyllables(line), 0)
  const density = lines.length > 0 ? syllableCount / lines.length : 0

  // Blocks separated by blank lines; falls back to one block when the writer
  // pasted without spacing.
  const blocks: string[][] = []
  let current: string[] = []
  for (const line of rawLines) {
    if (line.trim().length === 0) {
      if (current.length > 0) blocks.push(current)
      current = []
    } else {
      current.push(line.trim())
    }
  }
  if (current.length > 0) blocks.push(current)

  const seen = new Map<string, number>()
  for (const block of blocks) {
    const key = block.join('\n').toLowerCase()
    seen.set(key, (seen.get(key) ?? 0) + 1)
  }
  const repeatedBlocks = new Set([...seen.entries()].filter(([, n]) => n > 1).map(([k]) => k))

  const sections: LyricSection[] = blocks.map((block, index) => ({
    label: detectLabel(block, index, repeatedBlocks),
    lines: block,
    density: block.length > 0
      ? block.reduce((total, line) => total + countLineSyllables(line), 0) / block.length
      : 0,
  }))

  const lineCounts = new Map<string, number>()
  for (const line of lines) {
    const key = line.toLowerCase()
    lineCounts.set(key, (lineCounts.get(key) ?? 0) + 1)
  }
  const repeatedLines = [...lineCounts.values()].filter((n) => n > 1).reduce((a, b) => a + b, 0)
  const repetitionRatio = lines.length > 0 ? repeatedLines / lines.length : 0

  // Mood scoring. A word preceded by a negator scores against its mood rather
  // than for it — "not alone" is not a dark line.
  const moodScores: MoodScore[] = []
  for (const [mood, terms] of Object.entries(MOOD_LEXICON)) {
    let score = 0
    const matched: string[] = []
    for (const [index, word] of words.entries()) {
      if (!terms.includes(word)) continue
      const negated = index > 0 && NEGATORS.has(words[index - 1])
      score += negated ? -0.5 : 1
      if (!negated && !matched.includes(word)) matched.push(word)
    }
    if (score > 0) moodScores.push({ mood, score, matched: matched.slice(0, 6) })
  }
  moodScores.sort((a, b) => b.score - a.score || a.mood.localeCompare(b.mood))

  const themes: string[] = []
  for (const [theme, terms] of Object.entries(THEME_LEXICON)) {
    const hits = words.filter((word) => terms.includes(word)).length
    if (hits >= 2) themes.push(theme)
  }

  const bpmRange = estimateBpm(density)

  const notes: string[] = []
  notes.push(
    `About ${density.toFixed(1)} syllables per line, which usually sits around ${bpmRange.min}–${bpmRange.max} BPM.`,
  )
  if (repetitionRatio > 0.25) {
    notes.push('Lines repeat a lot, so there is a strong hook to build around.')
  }
  if (sections.some((section) => section.label === 'Chorus')) {
    notes.push('A repeated block reads as the chorus.')
  }
  if (moodScores.length === 0) {
    notes.push('No strong mood words, so the mood match is weak — treat genre as the better signal.')
  }

  return {
    lineCount: lines.length,
    wordCount: words.length,
    syllableCount,
    density,
    repetitionRatio,
    sections,
    moods: moodScores.slice(0, 4),
    themes,
    bpmRange,
    suggestedGenres: genresFor(moodScores, density),
    notes,
  }
}
