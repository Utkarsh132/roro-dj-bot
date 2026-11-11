import { mutation, noContent, readJson, requireAuthed } from '@/lib/api'
import { cuid, strictObject } from '@/lib/validation'
import { markRead } from '@/server/services/notification-service'

const bodySchema = strictObject({
  notificationId: cuid,
})

export const POST = mutation(async (request) => {
  const { notificationId } = await readJson(request, bodySchema)
  const actor = await requireAuthed()
  // Scoped to the actor's own notifications inside the service.
  await markRead(actor, notificationId)
  return noContent()
})
