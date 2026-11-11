import { json, mutation, readJson, requireAuthed, route } from '@/lib/api'
import { notificationSettingsSchema } from '@/lib/account-settings'
import { getPreferences } from '@/server/services/notification-service'
import { saveNotificationSettings } from '@/server/services/account-settings-service'

export const GET = route(async () => {
  const actor = await requireAuthed()
  return json({ preferences: await getPreferences(actor) }, { headers: { 'Cache-Control': 'private, no-store' } })
})
export const PATCH = mutation(async (request) => {
  const actor = await requireAuthed()
  const { preferences } = await readJson(request, notificationSettingsSchema)
  await saveNotificationSettings(actor, preferences)
  return json({ updated: true })
})
