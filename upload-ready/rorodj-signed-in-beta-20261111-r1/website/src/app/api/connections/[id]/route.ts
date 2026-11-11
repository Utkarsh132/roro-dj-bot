import { json, mutation, readJson } from '@/lib/api'
import { requireUser } from '@/lib/auth'
import { strictObject, z } from '@/lib/validation'
import {
  acceptConnection,
  declineConnection,
  withdrawConnection,
} from '@/server/services/network-service'

/**
 * Respond to a connection request.
 *
 * The action is a named transition rather than a status the client writes, so
 * there is no path from "accept" to "set this row to whatever I like". Each
 * service function checks that the caller is the party entitled to make that
 * particular move — only the addressee can accept, only the requester can
 * withdraw.
 */
const bodySchema = strictObject({
  action: z.enum(['ACCEPT', 'DECLINE', 'WITHDRAW']),
})

export const POST = mutation<{ id: string }>(async (request, { params }) => {
  const actor = await requireUser()
  const { id } = await params
  const { action } = await readJson(request, bodySchema)

  const connection =
    action === 'ACCEPT'
      ? await acceptConnection(actor, id)
      : action === 'DECLINE'
        ? await declineConnection(actor, id)
        : await withdrawConnection(actor, id)

  return json({ connection: { id: connection.id, status: connection.status } })
})
