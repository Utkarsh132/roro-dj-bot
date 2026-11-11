import { json, mutation, readJson, withRateLimit } from '@/lib/api'
import { requireUser } from '@/lib/auth'
import { strictObject, text, z } from '@/lib/validation'
import { MAX_LYRIC_LENGTH, MIN_LYRIC_LENGTH } from '@/lib/lyrics'
import { complete, llmConfigured, LYRIC_SYSTEM_PROMPT } from '@/lib/llm'
import { AppError } from '@/lib/errors'

/**
 * Writing help for the lyric lab.
 *
 * Three deliberate constraints, all about the fact that each call costs money
 * at a provider:
 *
 *  - **Signed in only.** An anonymous endpoint that spends money is a faucet
 *    someone else can leave running.
 *  - **Rate limited per user**, not per visitor: a visitor key is a cookie and
 *    a cookie is free to discard.
 *  - **The system prompt is fixed server-side** and the client cannot supply
 *    one. Without that this is not a feature, it is an open proxy to a paid API
 *    that happens to be pointed at songwriting.
 *
 * The lyric lab still works with this switched off — it was built on
 * deterministic analysis and that path is untouched.
 */
const bodySchema = strictObject({
  lyrics: z.string().trim().min(MIN_LYRIC_LENGTH).max(MAX_LYRIC_LENGTH),
  // A closed set, not free text. Free-form instructions from the client are how
  // a lyric tool becomes a general-purpose chatbot on someone else's bill.
  task: z.enum(['tighten', 'rhymes', 'next-line', 'critique']),
  note: text(200).optional(),
})

const TASK_PROMPTS: Record<string, string> = {
  tighten: 'Tighten these lines. Keep the writer\'s voice and meaning; cut filler, fix stresses that fall awkwardly. Show the rewritten lines and say briefly what you changed.',
  rhymes: 'Suggest rhyme and near-rhyme options for the ends of these lines. Prefer near-rhymes that sound natural when sung over perfect rhymes that sound forced.',
  'next-line': 'Suggest three possible next lines that continue this, matching the syllable count and stress pattern of the last line. Number them.',
  critique: 'Give an honest, specific critique. Name the two strongest lines and the two weakest, and say why. Do not be encouraging for its own sake.',
}

export const POST = mutation(async (request) => {
  const user = await requireUser()

  if (!llmConfigured()) {
    throw new AppError(
      'NOT_IMPLEMENTED',
      'The writing assistant is not switched on for this deployment yet.',
    )
  }

  await withRateLimit('lyrics:assist', user.id)

  const input = await readJson(request, bodySchema)

  const result = await complete([
    { role: 'system', content: LYRIC_SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        TASK_PROMPTS[input.task],
        input.note ? `The writer adds: ${input.note}` : '',
        '',
        'Lyrics:',
        input.lyrics,
      ]
        .filter(Boolean)
        .join('\n'),
    },
  ])

  return json({ text: result.text })
})
