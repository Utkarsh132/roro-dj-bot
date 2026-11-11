import 'server-only'
import { getEnv } from '@/lib/env'
import { AppError } from '@/lib/errors'

/**
 * Text generation, behind one adapter.
 *
 * Disabled unless a key is configured, and disabled is a first-class state
 * rather than a crash: the lyric lab works without this — it always did, on
 * deterministic analysis — so a missing key must degrade the feature, not the
 * page.
 *
 * Every call is bounded. An LLM endpoint on a public site is a bill that grows
 * with traffic rather than with revenue, so the caller cannot choose the model,
 * cannot exceed the output ceiling, and cannot pass a system prompt. Those are
 * decided here, once.
 */

export interface LlmMessage {
  /**
   * `assistant` exists so a chat turn can send back what the model already
   * said. It is history, not instruction: only `system` carries authority, and
   * the only `system` message ever sent is one of the constants below.
   */
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface LlmResult {
  text: string
  /** Reported by the provider; used for logging spend, never shown to a user. */
  outputTokens: number | null
}

export interface LlmOptions {
  /** Clamped to `MAX_OUTPUT_TOKENS`; a caller can ask for less, never for more. */
  maxOutputTokens?: number
  temperature?: number
  /** Ask the provider to emit a single JSON object rather than prose. */
  json?: boolean
}

/** Hard ceiling regardless of what a caller asks for. */
const MAX_OUTPUT_TOKENS = 700
const REQUEST_TIMEOUT_MS = 30_000

export function llmConfigured(): boolean {
  return Boolean(process.env.LLM_API_KEY?.trim())
}

export async function complete(
  messages: LlmMessage[],
  options: LlmOptions = {},
): Promise<LlmResult> {
  const key = process.env.LLM_API_KEY?.trim()
  if (!key) {
    throw new AppError(
      'NOT_IMPLEMENTED',
      'The writing assistant is not configured on this deployment.',
    )
  }

  const model = process.env.LLM_MODEL?.trim() || 'gpt-4o-mini'
  const baseUrl = process.env.LLM_BASE_URL?.trim() || 'https://api.openai.com/v1'

  // AbortController rather than trusting the provider to answer: a hung request
  // holds a server-rendered page open, and on a single-vCPU host a handful of
  // those is the whole machine.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)

  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: Math.min(MAX_OUTPUT_TOKENS, options.maxOutputTokens ?? MAX_OUTPUT_TOKENS),
        temperature: options.temperature ?? 0.8,
        ...(options.json ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal: controller.signal,
    })

    if (!response.ok) {
      // The provider's own message is worth keeping in the log — "invalid api
      // key", "insufficient quota" and "rate limited" need different fixes and
      // an opaque failure sends someone hunting in the wrong place. It is not
      // shown to the user, who can do nothing with it.
      const detail = await response.text().catch(() => '')
      throw new AppError('INTERNAL', 'The writing assistant could not be reached.', {
        logDetail: { status: response.status, body: detail.slice(0, 300) },
      })
    }

    const payload = (await response.json()) as {
      choices?: { message?: { content?: string } }[]
      usage?: { completion_tokens?: number }
    }
    const text = payload.choices?.[0]?.message?.content?.trim() ?? ''
    if (!text) {
      throw new AppError('INTERNAL', 'The writing assistant returned nothing.')
    }

    return { text, outputTokens: payload.usage?.completion_tokens ?? null }
  } catch (error) {
    if (error instanceof AppError) throw error
    if (error instanceof Error && error.name === 'AbortError') {
      throw new AppError('INTERNAL', 'The writing assistant took too long.')
    }
    throw new AppError('INTERNAL', 'The writing assistant could not be reached.')
  } finally {
    clearTimeout(timer)
  }
}

/**
 * A completion that must come back as one JSON object.
 *
 * The provider is asked for JSON mode *and* the shape is re-validated by the
 * caller, because JSON mode guarantees syntax rather than semantics — a
 * well-formed object with the wrong keys is still well-formed. A model that
 * answers with prose anyway produces a clean 500 here rather than a `.map` of
 * undefined three layers up.
 */
export async function completeJson(
  messages: LlmMessage[],
  options: Omit<LlmOptions, 'json'> = {},
): Promise<unknown> {
  const result = await complete(messages, { ...options, json: true })

  try {
    return JSON.parse(result.text)
  } catch {
    // Some providers wrap JSON in a fenced block despite being asked not to.
    const fenced = /```(?:json)?\s*([\s\S]+?)```/.exec(result.text)
    if (fenced) {
      try {
        return JSON.parse(fenced[1])
      } catch {
        // Fall through to the error below.
      }
    }
    throw new AppError('INTERNAL', 'The assistant returned something unreadable.', {
      logDetail: { sample: result.text.slice(0, 300) },
    })
  }
}

/**
 * The system prompt for lyric help.
 *
 * Fixed here rather than accepted from the client, which is the difference
 * between a feature and an open proxy to a paid API. It also carries the house
 * rules so the assistant does not produce copy that contradicts the rest of the
 * product.
 */
export const LYRIC_SYSTEM_PROMPT = [
  'You help songwriters develop their own lyrics. You are a craft tool, not a ghostwriter.',
  '',
  'Rules:',
  '- Never reproduce lyrics from existing songs, even partially. If asked, decline and offer to work on the writer\'s own lines instead.',
  '- Work with what the writer gives you. Suggest, tighten, offer alternatives; do not replace their voice.',
  '- Be concrete: point at specific lines, name the problem, show one rewrite.',
  '- Keep prosody in mind — stress, syllable count, where the rhyme lands.',
  '- If the writer writes in German, answer in German and use "du".',
  '- Be brief. A songwriter wants a usable note, not an essay.',
].join('\n')

/**
 * The system prompt for the lyric lab chat.
 *
 * Free-form conversation is a wider door than the four fixed tasks in
 * `/api/lyrics/assist`, so the fence is moved into the prompt: the assistant
 * stays on songwriting, and it will not act as a general-purpose model for
 * whoever finds the endpoint. That is a soft boundary — the hard ones are still
 * auth, the rate limit, and the output ceiling, all enforced server-side.
 */
export const LYRIC_CHAT_SYSTEM_PROMPT = [
  'You are the writing assistant inside RORO\'s lyric lab. RORO is a German marketplace where',
  'musicians buy and sell beats, mixing, features and studio time.',
  '',
  'You help one songwriter with the lyrics they are working on: reading them, tightening them,',
  'suggesting rhymes and next lines, talking about structure, mood, flow and what kind of beat',
  'would carry them.',
  '',
  'Rules:',
  '- Stay on songwriting and the music around it. If asked for something unrelated — code, essays,',
  '  general knowledge, anything that is not this writer\'s song — say that is not what this tool is',
  '  for, in one sentence, and offer to go back to the lyrics.',
  '- Never reproduce lyrics from existing songs, even partially, and never continue an existing',
  '  song\'s words. If the writer pastes something that is already released, say so plainly and',
  '  offer to work on their own lines instead.',
  '- Never claim a beat, a producer or a video exists. Recommendations of real catalogue items come',
  '  from the platform, not from you.',
  '- Do not give legal advice about GEMA, licensing or contracts. Point at the platform\'s own',
  '  licence information and say a lawyer is the binding answer.',
  '- Never promise what a song will earn or how it will perform.',
  '- Be concrete: name the line, name the problem, show one rewrite.',
  '- If the writer writes in German, answer in German and use "du".',
  '- Be brief. A usable note, not an essay.',
].join('\n')

/**
 * The system prompt for lyric recognition.
 *
 * Two jobs in one call, because they need the same reading of the same text:
 * describe what the lyric *is*, and say whether it looks like something already
 * released. The second is hedged on purpose — a confident wrong "this is by X"
 * is worse than an honest "I am not sure", and the writer is about to spend
 * money on the answer.
 */
export const LYRIC_RECOGNITION_SYSTEM_PROMPT = [
  'You read song lyrics and describe them for a beat-matching engine. Respond with a single JSON',
  'object and nothing else.',
  '',
  'Schema:',
  '{',
  '  "language": string,            // English name of the language, e.g. "German"',
  '  "summary": string,             // one or two sentences on what the lyric is about',
  '  "moods": string[],             // 1-4, lowercase, e.g. "melancholic", "defiant"',
  '  "themes": string[],            // 1-5, lowercase noun phrases',
  '  "genres": string[],            // 1-4 genres the words suit, most likely first',
  '  "vocalStyle": string,          // one of "rapped", "sung", "mixed", "spoken"',
  '  "bpmMin": number,              // plausible tempo floor, 40-200',
  '  "bpmMax": number,              // plausible tempo ceiling, 40-200',
  '  "searchKeywords": string[],    // 2-5 short terms a producer would use to look for a fitting beat',
  '  "origin": {',
  '    "verdict": string,           // "original" | "uncertain" | "likely-existing"',
  '    "confidence": number,        // 0-1',
  '    "note": string,              // one sentence explaining the verdict',
  '    "title": string | null,      // only when verdict is "likely-existing"',
  '    "artist": string | null      // only when verdict is "likely-existing"',
  '  }',
  '}',
  '',
  'Rules for "origin":',
  '- Use "likely-existing" only when you actually recognise the words as a released song and can',
  '  name it. Do not guess from style, genre or subject matter.',
  '- Use "uncertain" when the lines feel familiar but you cannot name the source.',
  '- Use "original" when nothing suggests this is a published song. Unremarkable phrasing is not',
  '  evidence of copying; most lyrics people paste here are their own.',
  '- Never quote the suspected song\'s lyrics back. The title and artist are enough.',
  '',
  'Describe only. Do not write, extend or rewrite the lyric.',
].join('\n')
