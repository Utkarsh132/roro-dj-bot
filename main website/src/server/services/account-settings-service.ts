import 'server-only'
import type { SessionUser } from '@/lib/auth'
import type { ProfileSettingsInput, PreferenceInput } from '@/lib/account-settings'
import { db, type DbClient } from '@/lib/db'
import { verifyPassword } from '@/lib/crypto'
import { forbidden, unauthenticated } from '@/lib/errors'
import { normalizeHandle } from '@/lib/handles'
import { withTransaction } from './auth-service'
import { changeHandle, deactivateAccount, updateAccount } from './user-service'
import { setAvailability, updateProfile } from './profile-service'
import { setPreference } from './notification-service'

export async function saveProfileSettings(actor: SessionUser, input: ProfileSettingsInput, client: DbClient = db): Promise<void> {
  const { displayName, handle, availability, availabilityNote, ...profile } = input
  await withTransaction(client, async (tx) => {
    await updateAccount(actor, { displayName }, tx)
    // Autofill and copy/paste may use the canonical handle instead of its
    // display spelling. That is still the current identity, not a rename.
    if (handle !== undefined && normalizeHandle(handle) !== actor.handle) await changeHandle(actor, handle, tx)
    await updateProfile(actor, profile, tx)
    if (availability !== undefined) {
      // This form does not edit scheduling dates. Preserve an existing
      // availability window instead of clearing it through service defaults.
      const current = await tx.profile.findUnique({ where: { userId: actor.id }, select: { availableFrom: true, availableUntil: true, availabilityNote: true } })
      await setAvailability(actor, {
        availability, note: availabilityNote === undefined ? current?.availabilityNote : availabilityNote,
        availableFrom: current?.availableFrom, availableUntil: current?.availableUntil,
      }, tx)
    }
  })
}

export async function saveNotificationSettings(actor: SessionUser, preferences: PreferenceInput[], client: DbClient = db): Promise<void> {
  await withTransaction(client, async (tx) => {
    for (const preference of preferences) await setPreference(actor, preference, tx)
  })
}

/** Hash work happens before the write transaction. Deactivation compares the
 * verified credential again under its User lock, so a completed reset cannot
 * be followed by an account transition authorized by the old password.
 */
export async function deactivateOwnAccount(actor: SessionUser, input: { currentPassword: string; reason?: string }, client: DbClient = db): Promise<void> {
  const user = await client.user.findUnique({ where: { id: actor.id }, select: { passwordHash: true, deletedAt: true } })
  if (!user || user.deletedAt) throw unauthenticated()
  if (!(await verifyPassword(input.currentPassword, user.passwordHash))) throw forbidden('Your current password is not correct.')
  await deactivateAccount(actor, { reason: input.reason, expectedPasswordHash: user.passwordHash }, client)
}
