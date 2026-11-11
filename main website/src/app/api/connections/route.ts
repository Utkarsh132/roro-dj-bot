import { created, json, mutation, readJson, route } from '@/lib/api'
import { requireUser } from '@/lib/auth'
import { cuid, optionalText, strictObject, z } from '@/lib/validation'
import { listConnections, sendConnectionRequest } from '@/server/services/network-service'

/**
 * Connection requests.
 *
 * The requester is always the session user — the client sends only who it wants
 * to reach and an optional note. The service owns the rest: rate limiting, the
 * block check, and the unique constraint that stops a pair accumulating
 * duplicate requests.
 */
const createSchema = strictObject({
  targetUserId: cuid,
  message: optionalText(500),
})

const listSchema = strictObject({
  status: z.enum(['PENDING', 'ACCEPTED', 'DECLINED', 'WITHDRAWN']).optional(),
  // Omitting direction means both, so there is no 'ALL' member to pass on.
  direction: z.enum(['INCOMING', 'OUTGOING']).optional(),
  cursor: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
})

export const GET = route(async (request) => {
  const actor = await requireUser()
  const url = new URL(request.url)
  const input = listSchema.parse(Object.fromEntries(url.searchParams))
  return json(await listConnections(actor, input))
})

export const POST = mutation(async (request) => {
  const actor = await requireUser()
  const { targetUserId, message } = await readJson(request, createSchema)
  const connection = await sendConnectionRequest(actor, targetUserId, message ?? null)

  return created({
    connection: {
      id: connection.id,
      status: connection.status,
      requesterId: connection.requesterId,
      addresseeId: connection.addresseeId,
    },
  })
})
