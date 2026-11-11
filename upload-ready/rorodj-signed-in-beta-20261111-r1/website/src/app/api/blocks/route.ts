import { json, mutation, route } from '@/lib/api'
import { requireUser } from '@/lib/auth'
import { cuid, optionalText, strictObject } from '@/lib/validation'
import { block, listBlocked, unblock } from '@/server/services/network-service'
import { readJson } from '@/lib/api'

/**
 * Blocking.
 *
 * The blocker is always the session user. Blocking is deliberately one-sided
 * and immediate — it removes follows in both directions and puts the other
 * person out of reach — so it takes no confirmation round trip.
 */
const createSchema = strictObject({
  targetUserId: cuid,
  reason: optionalText(500),
})

export const GET = route(async () => {
  const actor = await requireUser()
  return json(await listBlocked(actor))
})

export const POST = mutation(async (request) => {
  const actor = await requireUser()
  const { targetUserId, reason } = await readJson(request, createSchema)
  return json(await block(actor, targetUserId, reason ?? null))
})

export const DELETE = mutation(async (request) => {
  const actor = await requireUser()
  const targetUserId = new URL(request.url).searchParams.get('userId') ?? ''
  return json(await unblock(actor, targetUserId))
})
