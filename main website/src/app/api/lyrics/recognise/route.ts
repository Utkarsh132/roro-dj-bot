import { json, mutation, readJson, withRateLimit } from '@/lib/api'
import { requireUser } from '@/lib/auth'
import { strictObject, z } from '@/lib/validation'
import { MAX_LYRIC_LENGTH, MIN_LYRIC_LENGTH } from '@/lib/lyrics'
import { llmConfigured } from '@/lib/llm'
import { recogniseLyrics } from '@/server/services/lyric-recognition-service'
import { AppError } from '@/lib/errors'

/**
 * Read a lyric with the model: language, mood, theme, delivery, and whether it
 * looks like an already-released song.
 *
 * Same three constraints as `/api/lyrics/assist`, for the same reason — every
 * call spends money at a provider:
 *
 *  - **Signed in only.** An anonymous endpoint that spends money is a faucet
 *    someone else can leave running.
 *  - **Rate limited per user**, not per visitor.
 *  - **The system prompt is fixed server-side.**
 *
 * A POST rather than a GET because lyrics are unreleased work, and a query
 * string is written into server logs, browser history and every proxy between.
 *
 * Unlike `/api/lyrics/match`, this one sends the lyric to a third party. The
 * client is told so before it calls, and the UI says so at the point of use.
 */
const bodySchema = strictObject({
  lyrics: z.string().trim().min(MIN_LYRIC_LENGTH).max(MAX_LYRIC_LENGTH),
})

export const POST = mutation(async (request) => {
  const user = await requireUser()

  if (!llmConfigured()) {
    throw new AppError(
      'NOT_IMPLEMENTED',
      'Lyric recognition is not switched on for this deployment yet.',
    )
  }

  await withRateLimit('lyrics:recognise', user.id)

  const { lyrics } = await readJson(request, bodySchema)
  const result = await recogniseLyrics(lyrics)

  return json(result)
})
