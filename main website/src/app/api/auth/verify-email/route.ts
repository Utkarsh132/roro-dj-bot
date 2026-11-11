import { json, mutation, readJson, withRateLimit } from '@/lib/api'
import { rateLimitVisitorKey } from '@/lib/rate-limit-identity'
import { strictObject, z } from '@/lib/validation'
import { verifyEmail } from '@/server/services/auth-service'

const bodySchema = strictObject({
  token: z.string().trim().min(16).max(200),
})

export const POST = mutation(async (request) => {
  // Bounded so the token space cannot be walked.
  await withRateLimit('auth:verify-email', await rateLimitVisitorKey())

  const { token } = await readJson(request, bodySchema)
  const user = await verifyEmail(token)

  return json({ verified: user.emailVerifiedAt !== null })
})
