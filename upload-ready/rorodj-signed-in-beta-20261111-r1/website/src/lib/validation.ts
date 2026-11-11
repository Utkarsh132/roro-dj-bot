import { z } from 'zod'
import { validationFailed } from './errors'
import { readBoundedText } from './request-body'
import { HANDLE_MAX_LENGTH, HANDLE_MIN_LENGTH, validateHandle } from './handles'

/**
 * Input validation.
 *
 * Every value crossing a trust boundary — request bodies, query strings, form
 * data — is parsed through a schema before it reaches a service. Schemas are
 * strict by default so unknown keys are rejected rather than silently ignored,
 * which is what closes off mass-assignment.
 */

export { z }

/** Reject unknown keys: the core defence against mass assignment. */
export function strictObject<T extends z.ZodRawShape>(shape: T) {
  return z.object(shape).strict()
}

// ---------------------------------------------------------------------------
// Shared primitives
// ---------------------------------------------------------------------------

/** Trimmed, non-empty text with a hard ceiling so payloads stay bounded. */
export const text = (max: number, min = 1) =>
  z
    .string()
    .trim()
    .min(min, min === 1 ? 'This field is required.' : `Must be at least ${min} characters.`)
    .max(max, `Must be at most ${max} characters.`)

export const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Must be at most ${max} characters.`)
    .transform((value) => (value === '' ? null : value))
    .nullable()
    .optional()

export const cuid = z.string().min(1).max(64).regex(/^[a-z0-9]+$/i, 'Invalid identifier.')

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(254)
  .email('Enter a valid email address.')

/**
 * Password policy: length is the requirement that actually matters, so the
 * minimum is high and composition rules are limited to rejecting the obvious.
 */
export const passwordSchema = z
  .string()
  .min(10, 'Use at least 10 characters.')
  .max(200, 'Passwords must be at most 200 characters.')
  .refine((value) => !/^(.)\1+$/.test(value), 'Choose a less repetitive password.')
  .refine(
    (value) => !['password', 'passwort', '1234567890', 'qwertyuiop'].includes(value.toLowerCase()),
    'Choose a less common password.',
  )

export const handleSchema = z
  .string()
  .trim()
  .min(HANDLE_MIN_LENGTH)
  .max(HANDLE_MAX_LENGTH)
  .superRefine((value, ctx) => {
    const result = validateHandle(value)
    if (!result.ok) {
      ctx.addIssue({ code: 'custom', message: result.message ?? 'Invalid handle.' })
    }
  })

export const currencySchema = z.enum(['EUR', 'USD', 'GBP'])

/** Money in minor units. Never accepts a decimal from the client. */
export const amountMinorSchema = z
  .number()
  .int('Amounts must be whole minor units.')
  .min(0, 'Amounts cannot be negative.')
  .max(10_000_00, 'Amount exceeds the platform maximum.')

export const bpsSchema = z.number().int().min(0).max(10_000)

export const urlSchema = z
  .string()
  .trim()
  .max(500)
  .url('Enter a valid URL.')
  .refine(
    (value) => /^https?:\/\//i.test(value),
    'Only http and https links are allowed.',
  )

/**
 * A path the app will redirect to. Only same-site absolute paths are allowed,
 * which is what prevents an open redirect via `?next=`.
 */
export const safeRedirectSchema = z
  .string()
  .trim()
  .max(500)
  .refine((value) => value.startsWith('/') && !value.startsWith('//'), 'Invalid redirect target.')

export function safeRedirect(value: string | null | undefined, fallback = '/'): string {
  if (!value) return fallback
  const parsed = safeRedirectSchema.safeParse(value)
  return parsed.success ? parsed.data : fallback
}

// ---------------------------------------------------------------------------
// Music-domain primitives
// ---------------------------------------------------------------------------

export const MUSICAL_KEYS = [
  'C major', 'C minor', 'C# major', 'C# minor', 'D major', 'D minor',
  'D# major', 'D# minor', 'E major', 'E minor', 'F major', 'F minor',
  'F# major', 'F# minor', 'G major', 'G minor', 'G# major', 'G# minor',
  'A major', 'A minor', 'A# major', 'A# minor', 'B major', 'B minor',
] as const

export const musicalKeySchema = z.enum(MUSICAL_KEYS)

export const bpmSchema = z
  .number()
  .int('BPM must be a whole number.')
  .min(40, 'BPM must be at least 40.')
  .max(300, 'BPM must be at most 300.')

export const tagsSchema = z
  .array(text(30))
  .max(15, 'Use at most 15 tags.')
  .transform((tags) => [...new Set(tags.map((t) => t.toLowerCase()))])

// ---------------------------------------------------------------------------
// Pagination
// ---------------------------------------------------------------------------

export const paginationSchema = strictObject({
  cursor: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(24),
})

export type Pagination = z.infer<typeof paginationSchema>

// ---------------------------------------------------------------------------
// Parsing helpers
// ---------------------------------------------------------------------------

function flatten(error: z.ZodError): Record<string, string[]> {
  const fieldErrors: Record<string, string[]> = {}
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? issue.path.join('.') : '_form'
    ;(fieldErrors[key] ??= []).push(issue.message)
  }
  return fieldErrors
}

/** Parse or throw a 422 AppError carrying per-field messages. */
export function parseOrThrow<S extends z.ZodTypeAny>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input)
  if (!result.success) throw validationFailed(flatten(result.error))
  return result.data
}

/** Parse a JSON request body. Malformed JSON becomes a field error, not a 500. */
export async function parseJsonBody<S extends z.ZodTypeAny>(
  request: Request,
  schema: S,
): Promise<z.infer<S>> {
  let payload: unknown
  try {
    payload = JSON.parse(await readBoundedText(request, { maxBytes: 64 * 1024, deadlineMs: 15000 }))
  } catch (error) {
    // Preserve wire-limit/timeout errors rather than misreporting malformed JSON.
    if (error instanceof Error && 'status' in error) throw error
    throw validationFailed({ _form: ['Request body must be valid JSON.'] })
  }
  return parseOrThrow(schema, payload)
}

/** Parse `FormData`, collapsing single-valued fields to strings. */
export function parseFormData<S extends z.ZodTypeAny>(formData: FormData, schema: S): z.infer<S> {
  const raw: Record<string, unknown> = {}
  for (const [key, value] of formData.entries()) {
    if (value instanceof File) continue // Files are handled by the upload pipeline.
    if (key in raw) {
      const existing = raw[key]
      raw[key] = Array.isArray(existing) ? [...existing, value] : [existing, value]
    } else {
      raw[key] = value
    }
  }
  return parseOrThrow(schema, raw)
}

export function parseSearchParams<S extends z.ZodTypeAny>(
  params: URLSearchParams,
  schema: S,
): z.infer<S> {
  const raw: Record<string, unknown> = {}
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key)
    raw[key] = values.length > 1 ? values : values[0]
  }
  return parseOrThrow(schema, raw)
}

/** Non-throwing variant for form actions that re-render with errors. */
export function safeParse<S extends z.ZodTypeAny>(
  schema: S,
  input: unknown,
): { ok: true; data: z.infer<S> } | { ok: false; fieldErrors: Record<string, string[]> } {
  const result = schema.safeParse(input)
  return result.success
    ? { ok: true, data: result.data }
    : { ok: false, fieldErrors: flatten(result.error) }
}
