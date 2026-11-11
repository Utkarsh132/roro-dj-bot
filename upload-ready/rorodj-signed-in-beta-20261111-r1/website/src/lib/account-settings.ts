import { handleSchema, optionalText, passwordSchema, strictObject, text, z } from './validation'
import { AVAILABILITY_OPTIONS, PREFERENCE_GROUPS } from './account-settings-options'

const list = z.array(text(40)).max(12)

export const profileSettingsSchema = strictObject({
  displayName: text(80, 2),
  handle: handleSchema.optional(),
  tagline: optionalText(120),
  bio: optionalText(2000),
  city: optionalText(80),
  country: z.string().trim().regex(/^(?:[a-zA-Z]{2})?$/, 'Use a two-letter country code.').optional(),
  timezone: optionalText(60),
  genres: list.optional(),
  instruments: list.optional(),
  skills: list.optional(),
  languages: list.optional(),
  responseTimeHours: z.number().int().min(1).max(720).nullable().optional(),
  availability: z.enum(AVAILABILITY_OPTIONS).optional(),
  availabilityNote: optionalText(200),
})

export const preferenceSchema = strictObject({ group: z.enum(PREFERENCE_GROUPS), inApp: z.boolean(), email: z.boolean() })
export const notificationSettingsSchema = strictObject({
  preferences: z.array(preferenceSchema).min(1).max(PREFERENCE_GROUPS.length)
    .refine((values) => new Set(values.map((value) => value.group)).size === values.length, 'Choose each group once.'),
})
export const passwordChangeSchema = strictObject({
  currentPassword: z.string().min(1).max(200),
  newPassword: passwordSchema,
  confirmPassword: z.string().min(1).max(200),
}).refine((value) => value.newPassword === value.confirmPassword, { path: ['confirmPassword'], message: 'The passwords must match.' })
export const deactivationSchema = strictObject({
  currentPassword: z.string().min(1).max(200),
  confirmed: z.literal(true),
  reason: z.string().trim().max(500).optional(),
})

export type ProfileSettingsInput = z.infer<typeof profileSettingsSchema>
export type PreferenceInput = z.infer<typeof preferenceSchema>
