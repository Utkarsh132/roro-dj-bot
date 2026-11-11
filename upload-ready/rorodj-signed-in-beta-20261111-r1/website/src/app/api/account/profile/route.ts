import { json, mutation, readJson, requireAuthed } from '@/lib/api'
import { profileSettingsSchema } from '@/lib/account-settings'
import { saveProfileSettings } from '@/server/services/account-settings-service'

export const PATCH = mutation(async (request) => {
  const actor = await requireAuthed()
  await saveProfileSettings(actor, await readJson(request, profileSettingsSchema))
  return json({ updated: true })
})
