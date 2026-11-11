import { json, mutation, readJson, requireAuthed } from '@/lib/api'
import { strictObject, z } from '@/lib/validation'
import { markAllRead } from '@/server/services/notification-service'
import { NOTIFICATION_GROUPS } from '../_schemas'

const bodySchema = strictObject({
  /** Omit to clear every group. */
  group: z.enum(NOTIFICATION_GROUPS).optional(),
})

export const POST = mutation(async (request) => {
  const { group } = await readJson(request, bodySchema)
  const actor = await requireAuthed()
  return json({ count: await markAllRead(actor, group) })
})
