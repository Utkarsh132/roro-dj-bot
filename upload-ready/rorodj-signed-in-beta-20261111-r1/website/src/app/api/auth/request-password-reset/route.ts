import { accepted, mutation, readJson, withRateLimit } from '@/lib/api'
import { rateLimitVisitorKey } from '@/lib/rate-limit-identity'
import { emailSchema, strictObject } from '@/lib/validation'
import { requestPasswordReset } from '@/server/services/auth-service'

const bodySchema = strictObject({ email: emailSchema })

export const POST = mutation(async (request) => {
  await withRateLimit('auth:password-reset', await rateLimitVisitorKey())

  const { email } = await readJson(request, bodySchema)
  await requestPasswordReset(email)

  // Identical response for a known and an unknown address.
  return accepted({ accepted: true })
})
