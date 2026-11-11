import { json, mutation, readJson, withRateLimit } from '@/lib/api'
import { rateLimitVisitorKey } from '@/lib/rate-limit-identity'
import { emailSchema, strictObject, z } from '@/lib/validation'
import { verifyEmailByCode } from '@/server/services/auth-service'

/**
 * Verify an email address with the six-digit code from the message.
 *
 * The same effect as clicking the link, reached differently: on a phone the
 * mail app and the browser are separate contexts, and typing six digits is
 * usually faster and more reliable than round-tripping through a link.
 *
 * Guessing is bounded from two directions. This route rate-limits by visitor,
 * and `verifyEmailByCode` burns the token after a handful of wrong attempts —
 * either alone is insufficient, since a per-token counter does nothing against
 * an attacker who can request fresh tokens, and a per-client limit does nothing
 * against a distributed one.
 */
const bodySchema = strictObject({
  email: emailSchema,
  // Exactly six digits. Trimmed first because a code pasted from an email
  // client routinely arrives with whitespace around it, and rejecting that
  // would be a confusing failure for something the user copied correctly.
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the six-digit code from the email.'),
})

export const POST = mutation(async (request) => {
  await withRateLimit('auth:verify-email', await rateLimitVisitorKey())

  const input = await readJson(request, bodySchema)
  const user = await verifyEmailByCode(input.email, input.code)

  return json({ verified: user.emailVerifiedAt !== null })
})
