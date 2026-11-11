import { json, mutation } from '@/lib/api'
import { requireUser } from '@/lib/auth'
import { markStorySeen } from '@/server/services/story-service'

/** Idempotent: a second open by the same viewer does not move the counter. */
export const POST = mutation<{ id: string }>(async (_request, { params }) => {
  const actor = await requireUser()
  const { id } = await params
  return json(await markStorySeen(actor, id))
})
