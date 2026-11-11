import { accepted, mutation, readJson, withRateLimit } from '@/lib/api'
import { rateLimitVisitorKey } from '@/lib/rate-limit-identity'
import { emailSchema, strictObject } from '@/lib/validation'
import { resendVerification } from '@/server/services/auth-service'

const bodySchema = strictObject({ email: emailSchema })

export const POST = mutation(async (request) => {
  await withRateLimit('auth:verify-email', await rateLimitVisitorKey())

  const { email } = await readJson(request, bodySchema)
  await resendVerification(email)

  // Always the same answer, whether or not the address has an account: this
  // endpoint must not be a way to enumerate users.
  return accepted({ accepted: true })
})
