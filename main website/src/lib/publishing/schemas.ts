import { strictObject, text, z } from '@/lib/validation'
import { normaliseIsrc, normaliseIswc } from './identifiers'

/**
 * Zod schemas for the publishing module.
 *
 * Two rules run through all of them, both inherited from the rest of the API:
 * objects are strict, so an unknown key is rejected rather than ignored, and
 * money is an integer in minor units — no schema here will accept `1500.00`.
 */

/** Mirrors the `Pro` enum in the schema. */
export const proSchema = z.enum([
  'GEMA',
  'ASCAP',
  'BMI',
  'PRS',
  'SACEM',
  'SUISA',
  'STIM',
  'BUMA',
  'SIAE',
  'OTHER',
  'NONE',
])

/**
 * An ISWC, normalised on the way in.
 *
 * The transform means everything downstream sees `T3021938542` regardless of
 * how the caller punctuated it, so a lookup cannot miss on formatting alone.
 *
 * Format is enforced; the check digit is not — see `isValidIswc` for why
 * rejecting on it would trade a recoverable failure for an unrecoverable one.
 * Surface it as a warning in the registration UI instead.
 */
export const iswcSchema = z
  .string()
  .trim()
  .max(20)
  .transform((value, ctx) => {
    const normalised = normaliseIswc(value)
    if (!normalised) {
      ctx.addIssue({ code: 'custom', message: 'Enter a valid ISWC, e.g. T-302.193.854-2.' })
      return z.NEVER
    }
    return normalised
  })

export const isrcSchema = z
  .string()
  .trim()
  .max(20)
  .transform((value, ctx) => {
    const normalised = normaliseIsrc(value)
    if (!normalised) {
      ctx.addIssue({ code: 'custom', message: 'Enter a valid ISRC, e.g. DE-A87-24-00122.' })
      return z.NEVER
    }
    return normalised
  })

/**
 * IPI Name Number: 9 or 11 digits, as societies issue them.
 * Leading zeros are significant, so it is a string and never a number.
 */
export const ipiNameNumberSchema = z
  .string()
  .trim()
  .transform((value) => value.replace(/\D/g, ''))
  .refine((value) => value.length === 9 || value.length === 11, 'An IPI is 9 or 11 digits.')

/**
 * One writer's share of a composition.
 *
 * `userId` and `externalName` are alternatives, not both: a co-writer without a
 * RORO account is named, and no attempt is made to invent an account for them.
 * Their money is held rather than redistributed — see the escrow state in the
 * distribution engine.
 */
export const publishingWriterSchema = strictObject({
  userId: z.string().max(64).optional(),
  externalName: text(120).optional(),
  role: z.enum(['PRODUCER', 'SONGWRITER', 'CO_PRODUCER', 'ARTIST', 'CONTRIBUTOR']),
  pro: proSchema.optional(),
  ipiNameNumber: ipiNameNumberSchema.optional(),
  /** Basis points. 10000 = 100%, so the set must sum to exactly 10000. */
  publishingShareBps: z.number().int().min(0).max(10_000),
}).refine(
  (writer) => Boolean(writer.userId) !== Boolean(writer.externalName),
  'Name the writer or link a RORO account, not both.',
)

export const registerWorkSchema = strictObject({
  trackId: z.string().min(1).max(64),
  title: text(200),
  iswc: iswcSchema.optional(),
  writers: z.array(publishingWriterSchema).min(1).max(20),
  /**
   * The click-wrap authority. Absent or false and nothing is registered —
   * this is the record that the producer asked for administration at all.
   */
  authorityAccepted: z.literal(true),
})

export const linkRecordingSchema = strictObject({
  workId: z.string().min(1).max(64),
  isrc: isrcSchema,
  title: text(200),
  artistName: text(120).optional(),
  licenceId: z.string().max(64).optional(),
})

// ---------------------------------------------------------------------------
// Inbound statement lines
// ---------------------------------------------------------------------------

/**
 * One royalty line as the publishing network sends it.
 *
 * `grossMinor` is integer cents. The brief the network works to sends decimal
 * dollars; that conversion happens at their edge, not ours, because a float
 * that reaches this schema has already lost the cent it was going to lose.
 */
export const royaltyLineSchema = strictObject({
  /** The network's own id for this statement line. The idempotency key. */
  externalId: text(120),
  iswc: iswcSchema.optional(),
  isrc: isrcSchema.optional(),
  period: text(20),
  grossMinor: z.number().int().min(0).max(100_000_000_00),
  currency: z.literal('EUR'),
}).refine((line) => Boolean(line.iswc) || Boolean(line.isrc), {
  message: 'A royalty line needs an ISWC or an ISRC to be matched to a work.',
})

export const royaltyWebhookSchema = strictObject({
  /** The network's delivery id, distinct from any single line's id. */
  eventId: text(120),
  eventType: z.literal('royalty.distribution'),
  lines: z.array(royaltyLineSchema).min(1).max(500),
})

export type RoyaltyLineInput = z.infer<typeof royaltyLineSchema>
export type RoyaltyWebhookInput = z.infer<typeof royaltyWebhookSchema>
export type RegisterWorkInput = z.infer<typeof registerWorkSchema>
