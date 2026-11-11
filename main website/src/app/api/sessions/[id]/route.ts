import { mutation, noContent } from '@/lib/api'
import { requireUser } from '@/lib/auth'
import { revokeSession } from '@/server/services/user-service'

/**
 * Revoke one of the caller's own sessions.
 *
 * The service scopes the delete to the acting user, so a session id belonging
 * to someone else resolves to nothing rather than signing them out.
 */
export const DELETE = mutation<{ id: string }>(async (_request, { params }) => {
  const actor = await requireUser()
  const { id } = await params
  await revokeSession(actor, id)
  return noContent()
})
