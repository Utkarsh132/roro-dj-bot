import { json, mutation, readJson, withRateLimit } from '@/lib/api'
import { getAuth } from '@/lib/auth'
import { unauthenticated } from '@/lib/errors'
import { passwordChangeSchema } from '@/lib/account-settings'
import { changePassword } from '@/server/services/auth-service'

export const POST = mutation(async (request) => {
  const auth = await getAuth()
  if (!auth) throw unauthenticated()
  await withRateLimit('auth:password-reset', auth.user.id)
  const { currentPassword, newPassword } = await readJson(request, passwordChangeSchema)
  const result = await changePassword(auth.user, { currentPassword, newPassword, keepSessionId: auth.sessionId })
  return json({ updated: true, revokedSessions: result.revokedSessions })
})
