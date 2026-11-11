import { describe, expect, it } from 'vitest'
import { deactivationSchema, notificationSettingsSchema, passwordChangeSchema, profileSettingsSchema } from './account-settings'

describe('account-settings input boundaries', () => {
  it('rejects ownership, account-status and privilege assignment', () => {
    for (const field of ['userId', 'staffRole', 'role', 'status', 'passwordHash']) {
      expect(profileSettingsSchema.safeParse({ displayName: 'Synthetic Artist', [field]: 'foreign' }).success).toBe(false)
    }
  })
  it('bounds lists and profile text without silently truncating', () => {
    expect(profileSettingsSchema.safeParse({ displayName: 'Synthetic Artist', genres: Array(13).fill('pop') }).success).toBe(false)
    expect(profileSettingsSchema.safeParse({ displayName: 'Synthetic Artist', genres: ['x'.repeat(41)] }).success).toBe(false)
    expect(profileSettingsSchema.safeParse({ displayName: 'Synthetic Artist', country: 'Germany' }).success).toBe(false)
    expect(profileSettingsSchema.safeParse({ displayName: 'Synthetic Artist', responseTimeHours: 0 }).success).toBe(false)
    expect(profileSettingsSchema.parse({ displayName: ' Synthetic Artist ', country: 'de', genres: [' pop '] })).toMatchObject({ displayName: 'Synthetic Artist', country: 'de', genres: ['pop'] })
  })
  it('accepts only declared preference groups, without duplicate or essential-mail overrides', () => {
    const value = { group: 'SOCIAL', inApp: false, email: false }
    expect(notificationSettingsSchema.safeParse({ preferences: [value] }).success).toBe(true)
    expect(notificationSettingsSchema.safeParse({ preferences: [value, value] }).success).toBe(false)
    expect(notificationSettingsSchema.safeParse({ preferences: [{ ...value, group: 'PASSWORD_RESET' }] }).success).toBe(false)
    expect(notificationSettingsSchema.safeParse({ preferences: [value], userId: 'foreign' }).success).toBe(false)
  })
  it('requires matching new passwords and explicit deactivation confirmation', () => {
    expect(passwordChangeSchema.safeParse({ currentPassword: 'old-password', newPassword: 'new-password-123', confirmPassword: 'other-password-123' }).success).toBe(false)
    expect(deactivationSchema.safeParse({ currentPassword: 'old-password', confirmed: false }).success).toBe(false)
    expect(deactivationSchema.safeParse({ currentPassword: '', confirmed: true }).success).toBe(false)
  })
})
