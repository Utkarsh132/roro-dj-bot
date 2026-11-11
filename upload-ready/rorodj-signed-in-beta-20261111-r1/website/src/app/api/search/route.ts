import { json, queryFlag, queryList, readQuery, route, withRateLimit } from '@/lib/api'
import { rateLimitVisitorKey } from '@/lib/rate-limit-identity'
import { currencySchema, musicalKeySchema, strictObject, z } from '@/lib/validation'
import { SEARCH_ENTITY_TYPES, SEARCH_SORTS, search } from '@/server/services/search-service'

const querySchema = strictObject({
  q: z.string().trim().max(120).optional(),
  types: queryList(3).pipe(z.array(z.enum(SEARCH_ENTITY_TYPES))).optional(),
  sort: z.enum(SEARCH_SORTS).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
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

export const GET = route(async (request) => {
  // Search is cheap per call and expensive in aggregate, so it is bucketed by
  // visitor rather than by account.
  await withRateLimit('search:query', await rateLimitVisitorKey())

  const query = readQuery(request, querySchema)

  return json(
    await search(query.q ?? '', {
      types: query.types,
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
    }),
  )
})
