import 'server-only'
import { z } from 'zod'
import { analyseLyrics, MIN_LYRIC_LENGTH, type LyricAnalysis } from '@/lib/lyrics'
import { badRequest } from '@/lib/errors'
import { completeJson, LYRIC_RECOGNITION_SYSTEM_PROMPT } from '@/lib/llm'

/**
 * Reading a lyric with a model, on top of the deterministic pass.
 *
 * The two do different jobs and neither replaces the other. `analyseLyrics`
 * counts things that are actually in the text — syllables, repetition, mood
 * words from a visible lexicon — and can always explain itself. The model reads
 * meaning: what language this is, what it is about, whether it is rapped or
 * sung, and whether the words look like something already released. That second
 * job is the one nothing local can do.
 *
 * Where the two disagree the disagreement is reported rather than resolved.
 * Averaging a measurement with a guess produces a number that is neither, and
 * the writer is better served by "the count says 84-104, the model says
 * 120-140" than by a confident 102.
 */

export type OriginVerdict = 'original' | 'uncertain' | 'likely-existing'

export interface LyricOrigin {
  verdict: OriginVerdict
  /** 0–1, as reported by the model. Shown as words, never as a percentage. */
  confidence: number
  note: string
  /** Only ever populated for `likely-existing`. */
  title: string | null
  artist: string | null
}

export interface LyricRecognition {
  language: string
  summary: string
  moods: string[]
  themes: string[]
  genres: string[]
  vocalStyle: 'rapped' | 'sung' | 'mixed' | 'spoken'
  /** The model's tempo read. The counted one stays on `analysis.bpmRange`. */
  bpmRange: { min: number; max: number }
  searchKeywords: string[]
  origin: LyricOrigin
  /** Points where the model and the deterministic pass do not agree. */
  disagreements: string[]
}

export interface LyricRecognitionResult {
  analysis: LyricAnalysis
  recognition: LyricRecognition
}

/**
 * Deliberately forgiving. A model that returns `"moods": "sad"` instead of an
 * array, or a confidence of `85` instead of `0.85`, should produce a usable
 * result rather than a 500 — the shape is a request, not a contract.
 */
const stringList = (max: number) =>
  z
    .union([z.string(), z.array(z.unknown())])
    .optional()
    .transform((value) => {
      const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
      return [
        ...new Set(
          raw
            .map((entry) => String(entry).trim().toLowerCase())
            .filter((entry) => entry.length > 0 && entry.length <= 40),
        ),
      ].slice(0, max)
    })

const bpmValue = z
  .union([z.number(), z.string()])
  .optional()
  .transform((value) => {
    const parsed = typeof value === 'string' ? Number.parseFloat(value) : value
    return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null
  })

const modelSchema = z.object({
  language: z.string().trim().max(40).optional(),
  summary: z.string().trim().max(600).optional(),
  moods: stringList(4),
  themes: stringList(5),
  genres: stringList(4),
  vocalStyle: z.string().trim().max(20).optional(),
  bpmMin: bpmValue,
  bpmMax: bpmValue,
  searchKeywords: stringList(5),
  origin: z
    .object({
      verdict: z.string().trim().max(30).optional(),
      confidence: z.union([z.number(), z.string()]).optional(),
      note: z.string().trim().max(400).optional(),
      title: z.string().trim().max(200).nullish(),
      artist: z.string().trim().max(200).nullish(),
    })
    .optional(),
})

function clampBpm(value: number | null, fallback: number): number {
  if (value === null) return fallback
  return Math.round(Math.min(200, Math.max(40, value)))
}

function normaliseVerdict(raw: string | undefined): OriginVerdict {
  const value = (raw ?? '').trim().toLowerCase()
  if (value === 'likely-existing' || value === 'likely_existing' || value === 'existing') {
    return 'likely-existing'
  }
  if (value === 'uncertain' || value === 'unsure' || value === 'maybe') return 'uncertain'
  // Anything unrecognised falls to the harmless verdict. A parsing slip must not
  // be able to tell a writer their own song belongs to someone else.
  return 'original'
}

function normaliseConfidence(raw: number | string | undefined): number {
  const parsed = typeof raw === 'string' ? Number.parseFloat(raw) : raw
  if (typeof parsed !== 'number' || !Number.isFinite(parsed)) return 0
  // A model that answers 85 means 0.85.
  const scaled = parsed > 1 ? parsed / 100 : parsed
  return Math.min(1, Math.max(0, scaled))
}

function normaliseVocalStyle(raw: string | undefined): LyricRecognition['vocalStyle'] {
  const value = (raw ?? '').trim().toLowerCase()
  if (value === 'rapped' || value === 'rap') return 'rapped'
  if (value === 'sung' || value === 'singing') return 'sung'
  if (value === 'spoken' || value === 'spoken word') return 'spoken'
  return 'mixed'
}

/** Ranges overlap, or they do not. Two disjoint tempo reads are worth saying. */
function overlaps(a: { min: number; max: number }, b: { min: number; max: number }): boolean {
  return a.min <= b.max && b.min <= a.max
}

export function buildRecognition(raw: unknown, analysis: LyricAnalysis): LyricRecognition {
  const parsed = modelSchema.safeParse(raw)
  const model = parsed.success ? parsed.data : modelSchema.parse({})

  const bpmMin = clampBpm(model.bpmMin, analysis.bpmRange.min)
  const bpmMax = clampBpm(model.bpmMax, analysis.bpmRange.max)
  const bpmRange = { min: Math.min(bpmMin, bpmMax), max: Math.max(bpmMin, bpmMax) }

  const origin = model.origin ?? {}
  const verdict = normaliseVerdict(origin.verdict)

  const disagreements: string[] = []
  if (!overlaps(bpmRange, analysis.bpmRange)) {
    disagreements.push(
      `Tempo: your syllable density counts out at ${analysis.bpmRange.min}–${analysis.bpmRange.max} BPM, ` +
        `the model reads it at ${bpmRange.min}–${bpmRange.max}. Both are guesses; the count is the one you can check.`,
    )
  }

  const countedMoods = analysis.moods.map((entry) => entry.mood.toLowerCase())
  if (countedMoods.length > 0 && model.moods.length > 0) {
    const shared = model.moods.some((mood) =>
      countedMoods.some((counted) => counted.includes(mood) || mood.includes(counted)),
    )
    if (!shared) {
      disagreements.push(
        `Mood: the word list found ${countedMoods.join(', ')}; the model reads it as ${model.moods.join(', ')}.`,
      )
    }
  }

  return {
    language: model.language?.trim() || 'Unknown',
    summary: model.summary?.trim() || '',
    moods: model.moods,
    themes: model.themes,
    genres: model.genres,
    vocalStyle: normaliseVocalStyle(model.vocalStyle),
    bpmRange,
    searchKeywords: model.searchKeywords,
    origin: {
      verdict,
      confidence: normaliseConfidence(origin.confidence),
      note: origin.note?.trim() || '',
      // Naming a song only makes sense alongside the verdict that says so.
      title: verdict === 'likely-existing' ? (origin.title?.trim() || null) : null,
      artist: verdict === 'likely-existing' ? (origin.artist?.trim() || null) : null,
    },
    disagreements,
  }
}

export async function recogniseLyrics(lyrics: string): Promise<LyricRecognitionResult> {
  if (lyrics.trim().length < MIN_LYRIC_LENGTH) {
    throw badRequest(`Paste at least ${MIN_LYRIC_LENGTH} characters so there is something to read.`)
  }

  const analysis = analyseLyrics(lyrics)

  const raw = await completeJson(
    [
      { role: 'system', content: LYRIC_RECOGNITION_SYSTEM_PROMPT },
      { role: 'user', content: `Lyrics:\n${lyrics}` },
    ],
    // Description, not invention: a low temperature keeps the same lyric
    // producing the same reading twice in a row.
    { temperature: 0.2, maxOutputTokens: 600 },
  )

  return { analysis, recognition: buildRecognition(raw, analysis) }
}
