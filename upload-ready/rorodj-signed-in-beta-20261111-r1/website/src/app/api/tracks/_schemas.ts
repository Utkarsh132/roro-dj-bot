import { queryFlag, queryList } from '@/lib/api'
import { TRACK_SORTS } from '@/server/services/track-service'
import {
  bpmSchema,
  currencySchema,
  cuid,
  musicalKeySchema,
  optionalText,
  strictObject,
  tagsSchema,
  text,
  z,
} from '@/lib/validation'

/**
 * Shared track schemas.
 *
 * Note what is absent: `status`, `producerId`, `slug`, `playCount`,
 * `previewAssetId` and anything price-shaped. Status transitions are named
 * service functions, ownership comes from the session, and prices live on
 * licence options — none of them are writable by naming a field here, and
 * `strictObject` turns an attempt into a 422 rather than a silent drop.
 */

export const SAMPLE_DECLARATIONS = [
  'NO_SAMPLES',
  'ROYALTY_FREE_SAMPLES',
  'CLEARED_SAMPLES',
  'UNCLEARED_SAMPLES',
  'NOT_DECLARED',
] as const

export const TRACK_STATUSES = [
  'DRAFT',
  'PROCESSING',
  'PUBLISHED',
  'UNLISTED',
  'ARCHIVED',
  'TAKEN_DOWN',
] as const

export const createTrackSchema = strictObject({
  title: text(120, 2),
  description: optionalText(4_000),
  bpm: bpmSchema.nullable().optional(),
  musicalKey: musicalKeySchema.nullable().optional(),
  genre: optionalText(60),
  subgenre: optionalText(60),
  mood: optionalText(60),
  tags: tagsSchema.optional(),
  instruments: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  isInstrumental: z.boolean().optional(),
  hasVocals: z.boolean().optional(),
  isExplicit: z.boolean().optional(),
  sampleDeclaration: z.enum(SAMPLE_DECLARATIONS).optional(),
  sampleNotes: optionalText(2_000),
  artworkAssetId: cuid.nullable().optional(),
  allowComments: z.boolean().optional(),
  allowOffers: z.boolean().optional(),
})

export const updateTrackSchema = createTrackSchema.partial()

/** Browse and filter. Everything is optional; a blank query is a valid browse. */
export const listTracksSchema = strictObject({
  query: z.string().trim().max(120).optional(),
  producerId: cuid.optional(),
  statuses: queryList(6).pipe(z.array(z.enum(TRACK_STATUSES))).optional(),
  sort: z.enum(TRACK_SORTS).optional(),
  limit: z.coerce.number().int().min(1).max(60).optional(),
  offset: z.coerce.number().int().min(0).max(5_000).optional(),

  genres: queryList().optional(),
  moods: queryList().optional(),
  instruments: queryList().optional(),
  bpmMin: z.coerce.number().int().min(20).max(400).optional(),
  bpmMax: z.coerce.number().int().min(20).max(400).optional(),
  musicalKey: musicalKeySchema.optional(),
  vocals: z.enum(['ANY', 'VOCAL', 'INSTRUMENTAL']).optional(),
  priceMinMinor: z.coerce.number().int().min(0).max(100_000_00).optional(),
  priceMaxMinor: z.coerce.number().int().min(0).max(100_000_00).optional(),
  currency: currencySchema.optional(),
  hasLicenceAvailable: queryFlag.optional(),
  exclusiveAvailable: queryFlag.optional(),
  durationMinSeconds: z.coerce.number().int().min(0).max(36_000).optional(),
  durationMaxSeconds: z.coerce.number().int().min(0).max(36_000).optional(),
  producerCity: z.string().trim().max(80).optional(),
  producerCountry: z.string().trim().max(2).optional(),
})

export type ListTracksQuery = z.infer<typeof listTracksSchema>

/** Split the flat query string into the shapes the service expects. */
export function toListTracksInput(query: ListTracksQuery) {
  return {
    query: query.query,
    producerId: query.producerId,
    statuses: query.statuses,
    sort: query.sort,
    limit: query.limit,
    offset: query.offset,
    filters: {
      genres: query.genres,
      moods: query.moods,
      instruments: query.instruments,
      bpmMin: query.bpmMin,
      bpmMax: query.bpmMax,
      musicalKey: query.musicalKey,
      vocals: query.vocals,
      priceMinMinor: query.priceMinMinor,
      priceMaxMinor: query.priceMaxMinor,
      currency: query.currency,
      hasLicenceAvailable: query.hasLicenceAvailable,
      exclusiveAvailable: query.exclusiveAvailable,
      durationMinSeconds: query.durationMinSeconds,
      durationMaxSeconds: query.durationMaxSeconds,
      producerCity: query.producerCity,
      producerCountry: query.producerCountry,
    },
  }
}
