import { json, mutation, readJson, withRateLimit } from '@/lib/api'
import { requireUser } from '@/lib/auth'
import { strictObject, z } from '@/lib/validation'
import { analyseLyrics, MAX_LYRIC_LENGTH, MIN_LYRIC_LENGTH } from '@/lib/lyrics'
import { youtubeConfigured } from '@/lib/youtube'
import { findYoutubeBeats } from '@/server/services/youtube-beat-service'
import type { LyricRecognition } from '@/server/services/lyric-recognition-service'
import { AppError } from '@/lib/errors'

/**
 * Uploaded beats on YouTube that plausibly fit the lyric.
 *
 * Signed in and rate limited like the other paid endpoints, but the scarce
 * resource here is quota rather than money: a Data API project gets 10,000
 * units a day and one search costs 100, so the whole deployment has roughly a
 * hundred uncached searches per day to spend. See `lyrics:youtube` in
 * `rate-limit.ts` and the cache in `lib/youtube.ts`.
 *
 * The deterministic analysis is recomputed here rather than accepted from the
 * client — it is cheap and local, and there is no reason to trust a number that
 * came back from a browser. The model's reading is accepted as a *hint*,
 * because the alternative is paying for a second recognition call on every
 * search; every field of it is length-bounded and only ever ends up inside a
 * search string.
 */
const recognitionHintSchema = strictObject({
  language: z.string().trim().max(40).optional(),
  moods: z.array(z.string().trim().max(40)).max(4).optional(),
  genres: z.array(z.string().trim().max(40)).max(4).optional(),
  searchKeywords: z.array(z.string().trim().max(40)).max(5).optional(),
  vocalStyle: z.enum(['rapped', 'sung', 'mixed', 'spoken']).optional(),
  bpmMin: z.number().int().min(40).max(300).optional(),
  bpmMax: z.number().int().min(40).max(300).optional(),
})

const bodySchema = strictObject({
  lyrics: z.string().trim().min(MIN_LYRIC_LENGTH).max(MAX_LYRIC_LENGTH),
  recognition: recognitionHintSchema.optional(),
})

type RecognitionHint = z.infer<typeof recognitionHintSchema>

/** Fill the hint out into the shape the ranking expects. */
function toRecognition(
  hint: RecognitionHint | undefined,
  fallback: { min: number; max: number },
): LyricRecognition | null {
  if (!hint) return null

  const min = hint.bpmMin ?? fallback.min
  const max = hint.bpmMax ?? fallback.max

  return {
    language: hint.language ?? 'Unknown',
    summary: '',
    moods: hint.moods ?? [],
    themes: [],
    genres: hint.genres ?? [],
    vocalStyle: hint.vocalStyle ?? 'mixed',
    bpmRange: { min: Math.min(min, max), max: Math.max(min, max) },
    searchKeywords: hint.searchKeywords ?? [],
    origin: { verdict: 'original', confidence: 0, note: '', title: null, artist: null },
    disagreements: [],
  }
}

export const POST = mutation(async (request) => {
  const user = await requireUser()

  if (!youtubeConfigured()) {
    throw new AppError(
      'NOT_IMPLEMENTED',
      'Beat search on YouTube is not switched on for this deployment yet.',
    )
  }

  await withRateLimit('lyrics:youtube', user.id)

  const input = await readJson(request, bodySchema)
  const analysis = analyseLyrics(input.lyrics)

  const result = await findYoutubeBeats({
    analysis,
    recognition: toRecognition(input.recognition, analysis.bpmRange),
  })

  return json(result)
})
