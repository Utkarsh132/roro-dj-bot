import { cookies } from 'next/headers'
import { mutation, noContent, readJson, requireAuthed, withRateLimit } from '@/lib/api'
import { CSRF_COOKIE, SESSION_COOKIE } from '@/lib/auth'
import { deactivationSchema } from '@/lib/account-settings'
import { deactivateOwnAccount } from '@/server/services/account-settings-service'

export const POST = mutation(async (request) => {
  const actor = await requireAuthed()
  await withRateLimit('auth:login', actor.id)
  const { currentPassword, reason } = await readJson(request, deactivationSchema)
  await deactivateOwnAccount(actor, { currentPassword, reason })
  // Only clear the browser's state after deactivation and revocation committed.
  const jar = await cookies()
  jar.delete(SESSION_COOKIE)
  jar.delete(CSRF_COOKIE)
  return noContent()
})
