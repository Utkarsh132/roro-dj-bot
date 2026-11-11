import { json, mutation, readJson, withRateLimit } from '@/lib/api'
import { rateLimitVisitorKey } from '@/lib/rate-limit-identity'
import { emailSchema, strictObject, z } from '@/lib/validation'
import { signIn } from '@/server/services/auth-service'

const bodySchema = strictObject({
  email: emailSchema,
  // Deliberately not `passwordSchema`: sign-in validates against the stored
  // hash, and applying the signup policy here would tell an attacker which
  // guesses were not even worth hashing.
  password: z.string().min(1).max(400),
})

export const POST = mutation(async (request) => {
  const clientKey = await rateLimitVisitorKey()
  await withRateLimit('auth:login', clientKey)

  const input = await readJson(request, bodySchema)
  // `signIn` issues the session and sets its cookies; nothing session-shaped is
  // taken from, or returned to, the client here. This route already consumed
  // the visitor budget before parsing; the service still applies its separate
  // email budget and retains its optional visitor guard for direct callers.
  const { user } = await signIn(input)

  return json({
    user: {
      id: user.id,
      handle: user.handleDisplay,
      displayName: user.displayName,
      role: user.role,
      emailVerified: user.emailVerifiedAt !== null,
    },
  })
})
