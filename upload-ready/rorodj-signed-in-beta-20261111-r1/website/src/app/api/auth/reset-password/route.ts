import { json, mutation, readJson, withRateLimit } from '@/lib/api'
import { rateLimitVisitorKey } from '@/lib/rate-limit-identity'
import { passwordSchema, strictObject, z } from '@/lib/validation'
import { resetPassword } from '@/server/services/auth-service'

const bodySchema = strictObject({
  token: z.string().trim().min(16).max(200),
  newPassword: passwordSchema,
})

export const POST = mutation(async (request) => {
  await withRateLimit('auth:password-reset', await rateLimitVisitorKey())

  const input = await readJson(request, bodySchema)
  // The service consumes the token and revokes every existing session.
  await resetPassword(input)

  return json({ reset: true })
})
