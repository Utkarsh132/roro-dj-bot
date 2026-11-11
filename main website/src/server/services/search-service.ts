import 'server-only'
import type { TrackStatus } from '@/generated/prisma'
import type { SessionUser } from '@/lib/auth'
import { db, Prisma, type DbClient } from '@/lib/db'
import { badRequest, forbidden } from '@/lib/errors'

/**
 * Search, autocomplete and recommendations.
 *
 * Text matching runs against `SearchDocument.keywords` — one lowercased,
 * space-joined haystack per entity — so a single indexed table serves people,
 * beats and services. Structured filters then run against the real tables,
 * because BPM, key, price and licence availability live there and a denormalised
 * copy would drift the moment a producer edits a licence tier.
 *
 * Everything goes through Prisma's parameterised query builder. There is no
 * string-concatenated SQL in this file, and user input never reaches a query as
 * anything but a bound value; LIKE wildcards are stripped from terms so a
 * pasted `%` cannot turn a search into a table scan.
 */

export const SEARCH_ENTITY_TYPES = ['PERSON', 'BEAT', 'SERVICE'] as const
export type SearchEntityType = (typeof SEARCH_ENTITY_TYPES)[number]

// ---------------------------------------------------------------------------
// Text normalisation
// ---------------------------------------------------------------------------

const MAX_TERMS = 8
const MAX_TERM_LENGTH = 40

/** Lowercase, strip LIKE metacharacters, split into bounded terms. */
export function tokenise(query: string): string[] {
  return query
    .toLowerCase()
    .replace(/[%_\\]/g, ' ')
    .split(/[^\p{L}\p{N}#'-]+/u)
    .map((term) => term.trim().slice(0, MAX_TERM_LENGTH))
    .filter((term) => term.length > 0)
    .slice(0, MAX_TERMS)
}

/** Build the haystack stored on a document: lowercase, deduplicated, joined. */
export function buildKeywords(parts: Array<string | null | undefined>): string {
  const tokens = new Set<string>()
  for (const part of parts) {
    if (!part) continue
    for (const token of tokenise(String(part))) tokens.add(token)
  }
  return [...tokens].join(' ')
}

function locationLabel(city?: string | null, country?: string | null): string | null {
  const parts = [city, country].filter((part): part is string => Boolean(part))
  return parts.length > 0 ? parts.join(', ') : null
}

// ---------------------------------------------------------------------------
// Indexing
// ---------------------------------------------------------------------------

interface DocumentInput {
  entityType: SearchEntityType
  entityId: string
  /**
   * Set only on PERSON documents. `SearchDocument.ownerId` is unique, so a
   * producer's beats and services must leave it null; their owner is carried in
   * the subtitle and keywords instead.
   */
  ownerId: string | null
  title: string
  subtitle: string | null
  keywords: string
  genres: string[]
  moods: string[]
  location: string | null
  popularity: number
  isPublic: boolean
}

async function buildPersonDocument(userId: string, client: DbClient): Promise<DocumentInput | null> {
  const user = await client.user.findFirst({
    where: { id: userId, deletedAt: null },
    select: {
      id: true,
      handle: true,
      handleDisplay: true,
      displayName: true,
      role: true,
      status: true,
      followerCount: true,
      trackCount: true,
      profile: {
        select: {
          tagline: true,
          city: true,
          country: true,
          genres: true,
          instruments: true,
          skills: true,
          availability: true,
        },
      },
    },
  })
  if (!user) return null

  const profile = user.profile
  return {
    entityType: 'PERSON',
    entityId: user.id,
    ownerId: user.id,
    title: user.displayName,
    subtitle: `@${user.handleDisplay}`,
    keywords: buildKeywords([
      user.displayName,
      user.handle,
      user.handleDisplay,
      profile?.tagline,
      profile?.city,
      profile?.country,
      ...(profile?.genres ?? []),
      ...(profile?.instruments ?? []),
      ...(profile?.skills ?? []),
      user.role,
    ]),
    genres: profile?.genres ?? [],
    moods: [],
    location: locationLabel(profile?.city, profile?.country),
    // Followers and catalogue size are earned signals; neither can be set
    // directly by the account they rank.
    popularity: user.followerCount + user.trackCount * 2,
    isPublic: user.status === 'ACTIVE',
  }
}

async function buildBeatDocument(trackId: string, client: DbClient): Promise<DocumentInput | null> {
  const track = await client.track.findUnique({
    where: { id: trackId },
    select: {
      id: true,
      title: true,
      status: true,
      deletedAt: true,
      genre: true,
      subgenre: true,
      mood: true,
      tags: true,
      instruments: true,
      musicalKey: true,
      bpm: true,
      isInstrumental: true,
      hasVocals: true,
      playCount: true,
      saveCount: true,
      trendingScore: true,
      producer: {
        select: {
          displayName: true,
          handle: true,
          handleDisplay: true,
          profile: { select: { city: true, country: true } },
        },
      },
    },
  })
  if (!track) return null

  const location = locationLabel(track.producer.profile?.city, track.producer.profile?.country)
  return {
    entityType: 'BEAT',
    entityId: track.id,
    ownerId: null,
    title: track.title,
    subtitle: track.producer.displayName,
    keywords: buildKeywords([
      track.title,
      track.producer.displayName,
      track.producer.handle,
      track.genre,
      track.subgenre,
      track.mood,
      track.musicalKey,
      track.bpm ? `${track.bpm}bpm` : null,
      track.hasVocals ? 'vocal vocals' : 'instrumental',
      location,
      ...track.tags,
      ...track.instruments,
    ]),
    genres: [track.genre, track.subgenre].filter((g): g is string => Boolean(g)),
    moods: track.mood ? [track.mood] : [],
    location,
    popularity: track.trendingScore,
    isPublic: track.status === 'PUBLISHED' && track.deletedAt === null,
  }
}

async function buildServiceDocument(serviceId: string, client: DbClient): Promise<DocumentInput | null> {
  const service = await client.service.findUnique({
    where: { id: serviceId },
    select: {
      id: true,
      title: true,
      category: true,
      description: true,
      genres: true,
      tags: true,
      status: true,
      deletedAt: true,
      orderCount: true,
      provider: {
        select: {
          displayName: true,
          handle: true,
          profile: { select: { city: true, country: true } },
        },
      },
    },
  })
  if (!service) return null

  const location = locationLabel(service.provider.profile?.city, service.provider.profile?.country)
  return {
    entityType: 'SERVICE',
    entityId: service.id,
    ownerId: null,
    title: service.title,
    subtitle: service.provider.displayName,
    keywords: buildKeywords([
      service.title,
      service.category,
      service.provider.displayName,
      service.provider.handle,
      location,
      ...service.genres,
      ...service.tags,
      // The description is tokenised, not stored verbatim: the column is a
      // match haystack, not a second copy of the listing.
      service.description.slice(0, 500),
    ]),
    genres: service.genres,
    moods: [],
    location,
    popularity: service.orderCount,
    isPublic: service.status === 'ACTIVE' && service.deletedAt === null,
  }
}

async function buildDocument(
  entityType: SearchEntityType,
  entityId: string,
  client: DbClient,
): Promise<DocumentInput | null> {
  switch (entityType) {
    case 'PERSON':
      return buildPersonDocument(entityId, client)
    case 'BEAT':
      return buildBeatDocument(entityId, client)
    case 'SERVICE':
      return buildServiceDocument(entityId, client)
  }
}

/**
 * Add or refresh one entity's document. Called by the service that owns the
 * entity after it changes; an entity that no longer exists or is no longer
 * public is removed rather than left behind as a stale hit.
 */
export async function indexEntity(
  entityType: SearchEntityType,
  entityId: string,
  client: DbClient = db,
): Promise<void> {
  const document = await buildDocument(entityType, entityId, client)
  if (!document) {
    await removeFromIndex(entityId, client)
    return
  }

  const { entityId: id, ...rest } = document
  await client.searchDocument.upsert({
    where: { entityId: id },
    create: { entityId: id, ...rest },
    update: rest,
  })
}

export async function removeFromIndex(entityId: string, client: DbClient = db): Promise<void> {
  await client.searchDocument.deleteMany({ where: { entityId } })
}

export interface ReindexResult {
  people: number
  beats: number
  services: number
}

/**
 * Rebuild the whole index.
 *
 * Restricted to staff or an explicit `'system'` caller (a scheduled job), since
 * it walks every user, track and service. Passing `'system'` is a deliberate,
 * greppable admission that no human is on the other end of the call.
 */
export async function reindexAll(
  actor: SessionUser | 'system',
  client: DbClient = db,
  batchSize = 500,
): Promise<ReindexResult> {
  if (actor !== 'system' && actor.staffRole === null) {
    throw forbidden('Rebuilding the search index is restricted to Roro staff.')
  }

  const result: ReindexResult = { people: 0, beats: 0, services: 0 }

  for (let skip = 0; ; skip += batchSize) {
    const users = await client.user.findMany({
      where: { deletedAt: null },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: batchSize,
      skip,
    })
    if (users.length === 0) break
    for (const user of users) {
      await indexEntity('PERSON', user.id, client)
      result.people += 1
    }
  }

  for (let skip = 0; ; skip += batchSize) {
    const tracks = await client.track.findMany({
      where: { deletedAt: null },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: batchSize,
      skip,
    })
    if (tracks.length === 0) break
    for (const track of tracks) {
      await indexEntity('BEAT', track.id, client)
      result.beats += 1
    }
  }

  for (let skip = 0; ; skip += batchSize) {
    const services = await client.service.findMany({
      where: { deletedAt: null },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: batchSize,
      skip,
    })
    if (services.length === 0) break
    for (const service of services) {
      await indexEntity('SERVICE', service.id, client)
      result.services += 1
    }
  }

  return result
}

// ---------------------------------------------------------------------------
// Result shapes
// ---------------------------------------------------------------------------

export interface BeatHit {
  entityType: 'BEAT'
  id: string
  slug: string
  title: string
  producer: { id: string; handle: string; displayName: string; location: string | null }
  bpm: number | null
  musicalKey: string | null
  genre: string | null
  mood: string | null
  instruments: string[]
  durationSeconds: number | null
  isInstrumental: boolean
  hasVocals: boolean
  artworkAssetId: string | null
  playCount: number
  saveCount: number
  /** Null when the producer has published no active licence tier. */
  fromPriceMinor: number | null
  currency: string | null
  hasExclusiveAvailable: boolean
}

export interface PersonHit {
  entityType: 'PERSON'
  id: string
  handle: string
  displayName: string
  tagline: string | null
  location: string | null
  genres: string[]
  followerCount: number
  avatarAssetId: string | null
}

export interface ServiceHit {
  entityType: 'SERVICE'
  id: string
  slug: string
  title: string
  category: string
  provider: { id: string; handle: string; displayName: string; location: string | null }
  fromPriceMinor: number
  currency: string
  deliveryDays: number
}

export type SearchHit = BeatHit | PersonHit | ServiceHit

export interface SearchFacets {
  genres: Array<{ value: string; count: number }>
  moods: Array<{ value: string; count: number }>
  instruments: Array<{ value: string; count: number }>
  locations: Array<{ value: string; count: number }>
}

export interface SearchResults {
  query: string
  hits: SearchHit[]
  facets: SearchFacets
  hasMore: boolean
}

// ---------------------------------------------------------------------------
// Filters and sorts
// ---------------------------------------------------------------------------

export type VocalFilter = 'ANY' | 'VOCAL' | 'INSTRUMENTAL'

export interface BeatFilters {
  /** Internal catalogue scope; public searches still require PUBLISHED rows. */
  producerId?: string
  genres?: string[]
  moods?: string[]
  bpmMin?: number
  bpmMax?: number
  musicalKey?: string
  instruments?: string[]
  vocals?: VocalFilter
  priceMinMinor?: number
  priceMaxMinor?: number
  currency?: string
  /** Only beats with at least one active licence tier a buyer can purchase. */
  hasLicenceAvailable?: boolean
  /** Only beats whose exclusive tier is active and not yet sold. */
  exclusiveAvailable?: boolean
  durationMinSeconds?: number
  durationMaxSeconds?: number
  producerCity?: string
  producerCountry?: string
}

export const SEARCH_SORTS = [
  'recommended',
  'trending',
  'newest',
  'most_played',
  'most_saved',
  'price_asc',
  'price_desc',
] as const
export type SearchSort = (typeof SEARCH_SORTS)[number]

export interface SearchOptions {
  types?: SearchEntityType[]
  filters?: BeatFilters
  sort?: SearchSort
  limit?: number
  offset?: number
}

// People/service search retain their bounded relevance-candidate stage. Beats
// paginate the complete matching catalogue directly in PostgreSQL instead.
const TEXT_CANDIDATE_CAP = 500
const DEFAULT_LIMIT = 24
const MAX_LIMIT = 60

function caseInsensitiveAnyOf(values: string[]): Prisma.StringFilter[] {
  return values.map((value) => ({ equals: value, mode: 'insensitive' }))
}

/** Structured filters shared by public search and authorized owner browsing.
 * An owner scope is an internal authority decision, never a request filter. */
export function buildTrackWhere(filters: BeatFilters, candidateIds: string[] | null, owner?: OwnerPriceScope): Prisma.TrackWhereInput {
  const where: Prisma.TrackWhereInput = { deletedAt: null }
  const and: Prisma.TrackWhereInput[] = []

  if (candidateIds) where.id = { in: candidateIds }
  if (owner) {
    where.producerId = owner.producerId
    if (owner.statuses?.length) where.status = { in: owner.statuses }
    if (owner.titleQuery) where.title = { contains: owner.titleQuery.trim().slice(0, 80), mode: 'insensitive' }
  } else {
    where.status = 'PUBLISHED'
    if (filters.producerId) where.producerId = filters.producerId
  }

  if (filters.genres?.length) {
    and.push({
      OR: [
        ...caseInsensitiveAnyOf(filters.genres).map((genre) => ({ genre })),
        ...caseInsensitiveAnyOf(filters.genres).map((subgenre) => ({ subgenre })),
      ],
    })
  }
  if (filters.moods?.length) {
    and.push({ OR: caseInsensitiveAnyOf(filters.moods).map((mood) => ({ mood })) })
  }
  if (filters.bpmMin !== undefined || filters.bpmMax !== undefined) {
    where.bpm = {
      ...(filters.bpmMin !== undefined ? { gte: filters.bpmMin } : {}),
      ...(filters.bpmMax !== undefined ? { lte: filters.bpmMax } : {}),
    }
  }
  if (filters.musicalKey) where.musicalKey = { equals: filters.musicalKey, mode: 'insensitive' }
  if (filters.instruments?.length) where.instruments = { hasSome: filters.instruments }
  if (filters.vocals === 'VOCAL') where.hasVocals = true
  if (filters.vocals === 'INSTRUMENTAL') where.isInstrumental = true
  if (filters.durationMinSeconds !== undefined || filters.durationMaxSeconds !== undefined) {
    where.durationSeconds = {
      ...(filters.durationMinSeconds !== undefined ? { gte: filters.durationMinSeconds } : {}),
      ...(filters.durationMaxSeconds !== undefined ? { lte: filters.durationMaxSeconds } : {}),
    }
  }

  const priceFilter =
    filters.priceMinMinor !== undefined || filters.priceMaxMinor !== undefined
      ? {
          ...(filters.priceMinMinor !== undefined ? { gte: filters.priceMinMinor } : {}),
          ...(filters.priceMaxMinor !== undefined ? { lte: filters.priceMaxMinor } : {}),
        }
      : undefined

  if (priceFilter || filters.hasLicenceAvailable || filters.currency) {
    const eligible = { isActive: true, ...(priceFilter ? { priceMinor: priceFilter } : {}),
      ...(filters.currency ? { currency: filters.currency } : {}) }
    // When an exclusive has sold, only an active nonexclusive tier remains
    // purchasable. Match the same eligibility used by database price ordering.
    and.push({
      OR: [
        { exclusiveSoldAt: null, licenceOptions: { some: eligible } },
        { licenceOptions: { some: { ...eligible, isExclusive: false } } },
      ],
    })
  }

  if (filters.exclusiveAvailable) {
    // An exclusive that has already sold is not available, whatever the tier says.
    and.push({ exclusiveSoldAt: null, licenceOptions: { some: { isActive: true, isExclusive: true } } })
  }

  if (filters.producerCity || filters.producerCountry) {
    and.push({
      producer: {
        profile: {
          ...(filters.producerCity ? { city: { equals: filters.producerCity, mode: 'insensitive' } } : {}),
          ...(filters.producerCountry
            ? { country: { equals: filters.producerCountry, mode: 'insensitive' } }
            : {}),
        },
      },
    })
  }

  if (and.length > 0) where.AND = and
  return where
}

function trackOrderBy(sort: SearchSort): Prisma.TrackOrderByWithRelationInput[] {
  switch (sort) {
    case 'newest':
      return [{ publishedAt: 'desc' }, { id: 'desc' }]
    case 'most_played':
      return [{ playCount: 'desc' }, { id: 'desc' }]
    case 'most_saved':
      return [{ saveCount: 'desc' }, { id: 'desc' }]
    case 'trending':
      return [{ trendingScore: 'desc' }, { publishedAt: 'desc' }]
    case 'price_asc':
    case 'price_desc':
    case 'recommended':
      // `recommended` without a signed-in viewer is trending plus recency; the
      // personalised variant is `recommendBeats`, which explains itself.
      return [{ trendingScore: 'desc' }, { publishedAt: 'desc' }]
  }
}

const trackSelect = {
  id: true,
  slug: true,
  title: true,
  bpm: true,
  musicalKey: true,
  genre: true,
  mood: true,
  instruments: true,
  durationSeconds: true,
  isInstrumental: true,
  hasVocals: true,
  artworkAssetId: true,
  playCount: true,
  saveCount: true,
  trendingScore: true,
  publishedAt: true,
  exclusiveSoldAt: true,
  producer: {
    select: {
      id: true,
      handle: true,
      displayName: true,
      profile: { select: { city: true, country: true } },
    },
  },
  licenceOptions: {
    where: { isActive: true },
    select: { priceMinor: true, currency: true, isExclusive: true },
  },
} satisfies Prisma.TrackSelect

type TrackRow = Prisma.TrackGetPayload<{ select: typeof trackSelect }>

function toBeatHit(track: TrackRow, currency?: string): BeatHit {
  const available = track.licenceOptions.filter((o) => (!o.isExclusive || track.exclusiveSoldAt === null) && (!currency || o.currency === currency))
  const prices = available.map((option) => option.priceMinor)
  const cheapest = available.reduce<(typeof track.licenceOptions)[number] | null>(
    (best, option) => (best === null || option.priceMinor < best.priceMinor ? option : best),
    null,
  )
  return {
    entityType: 'BEAT',
    id: track.id,
    slug: track.slug,
    title: track.title,
    producer: {
      id: track.producer.id,
      handle: track.producer.handle,
      displayName: track.producer.displayName,
      location: locationLabel(track.producer.profile?.city, track.producer.profile?.country),
    },
    bpm: track.bpm,
    musicalKey: track.musicalKey,
    genre: track.genre,
    mood: track.mood,
    instruments: track.instruments,
    durationSeconds: track.durationSeconds,
    isInstrumental: track.isInstrumental,
    hasVocals: track.hasVocals,
    artworkAssetId: track.artworkAssetId,
    playCount: track.playCount,
    saveCount: track.saveCount,
    fromPriceMinor: prices.length > 0 ? Math.min(...prices) : null,
    currency: cheapest?.currency ?? null,
    hasExclusiveAvailable:
      track.exclusiveSoldAt === null && track.licenceOptions.some((option) => option.isExclusive),
  }
}

function buildFacets(tracks: TrackRow[]): SearchFacets {
  const count = (map: Map<string, number>, value: string | null | undefined) => {
    if (!value) return
    map.set(value, (map.get(value) ?? 0) + 1)
  }
  const genres = new Map<string, number>()
  const moods = new Map<string, number>()
  const instruments = new Map<string, number>()
  const locations = new Map<string, number>()

  for (const track of tracks) {
    count(genres, track.genre)
    count(moods, track.mood)
    for (const instrument of track.instruments) count(instruments, instrument)
    count(locations, locationLabel(track.producer.profile?.city, track.producer.profile?.country))
  }

  const top = (map: Map<string, number>) =>
    [...map.entries()]
      .map(([value, n]) => ({ value, count: n }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
      .slice(0, 12)

  return { genres: top(genres), moods: top(moods), instruments: top(instruments), locations: top(locations) }
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

/** Order the complete eligible catalogue in PostgreSQL, then fetch one page.
 * NULL prices are last in both directions; id is a stable tie breaker. */
export interface OwnerPriceScope {
  /** Supplied only after listTracks verifies owner/staff authority. */
  producerId: string
  statuses?: TrackStatus[]
  titleQuery?: string
}
export function cataloguePageQuery(filters: BeatFilters, terms: string[], sort: SearchSort, take: number, offset: number, owner?: OwnerPriceScope): Prisma.Sql {
  const clauses: Prisma.Sql[] = [Prisma.sql`t."deletedAt" IS NULL`]
  if (owner) {
    clauses.push(Prisma.sql`t."producerId" = ${owner.producerId}`)
    if (owner.statuses?.length) clauses.push(Prisma.sql`t.status::text IN (${Prisma.join(owner.statuses)})`)
    if (owner.titleQuery) clauses.push(Prisma.sql`position(${owner.titleQuery.trim().slice(0, 80).toLowerCase()} in lower(t.title)) > 0`)
  } else {
    clauses.push(Prisma.sql`t.status = 'PUBLISHED'`)
    if (filters.producerId) clauses.push(Prisma.sql`t."producerId" = ${filters.producerId}`)
  }
  const equalAny = (column: Prisma.Sql, values: string[]) => Prisma.sql`lower(${column}) IN (${Prisma.join(values.map((v) => v.toLowerCase()))})`
  if (filters.genres?.length) clauses.push(Prisma.sql`(${equalAny(Prisma.sql`t.genre`, filters.genres)} OR ${equalAny(Prisma.sql`t.subgenre`, filters.genres)})`)
  if (filters.moods?.length) clauses.push(equalAny(Prisma.sql`t.mood`, filters.moods))
  if (filters.musicalKey) clauses.push(Prisma.sql`lower(t."musicalKey") = ${filters.musicalKey.toLowerCase()}`)
  if (filters.instruments?.length) clauses.push(Prisma.sql`t.instruments && ARRAY[${Prisma.join(filters.instruments)}]::text[]`)
  if (filters.vocals === 'VOCAL') clauses.push(Prisma.sql`t."hasVocals" = true`)
  if (filters.vocals === 'INSTRUMENTAL') clauses.push(Prisma.sql`t."isInstrumental" = true`)
  if (filters.bpmMin !== undefined) clauses.push(Prisma.sql`t.bpm >= ${filters.bpmMin}`)
  if (filters.bpmMax !== undefined) clauses.push(Prisma.sql`t.bpm <= ${filters.bpmMax}`)
  if (filters.durationMinSeconds !== undefined) clauses.push(Prisma.sql`t."durationSeconds" >= ${filters.durationMinSeconds}`)
  if (filters.durationMaxSeconds !== undefined) clauses.push(Prisma.sql`t."durationSeconds" <= ${filters.durationMaxSeconds}`)
  const available = Prisma.sql`l."trackId" = t.id AND l."isActive" = true AND (NOT l."isExclusive" OR t."exclusiveSoldAt" IS NULL)`
  const priceClauses = [available]
  if (filters.currency) priceClauses.push(Prisma.sql`l.currency = ${filters.currency}`)
  const eligible = [...priceClauses]
  if (filters.priceMinMinor !== undefined) eligible.push(Prisma.sql`l."priceMinor" >= ${filters.priceMinMinor}`)
  if (filters.priceMaxMinor !== undefined) eligible.push(Prisma.sql`l."priceMinor" <= ${filters.priceMaxMinor}`)
  if (eligible.length > 1 || filters.hasLicenceAvailable) clauses.push(Prisma.sql`EXISTS (SELECT 1 FROM "TrackLicenceOption" l WHERE ${Prisma.join(eligible, ' AND ')})`)
  if (filters.exclusiveAvailable) clauses.push(Prisma.sql`t."exclusiveSoldAt" IS NULL AND EXISTS (SELECT 1 FROM "TrackLicenceOption" l WHERE ${available} AND l."isExclusive" = true)`)
  const producerClauses: Prisma.Sql[] = [Prisma.sql`p."userId" = t."producerId"`]
  if (filters.producerCity) producerClauses.push(Prisma.sql`lower(p.city) = ${filters.producerCity.toLowerCase()}`)
  if (filters.producerCountry) producerClauses.push(Prisma.sql`lower(p.country) = ${filters.producerCountry.toLowerCase()}`)
  if (producerClauses.length > 1) clauses.push(Prisma.sql`EXISTS (SELECT 1 FROM "Profile" p WHERE ${Prisma.join(producerClauses, ' AND ')})`)
  if (terms.length) clauses.push(Prisma.sql`EXISTS (SELECT 1 FROM "SearchDocument" d WHERE d."entityId" = t.id AND d."entityType" = 'BEAT' AND d."isPublic" = true AND ${Prisma.join(terms.map((term) => Prisma.sql`position(${term.toLowerCase()} in lower(d.keywords)) > 0`), ' AND ')})`)
  // Columns/directions are fixed clauses, never a caller-supplied SQL string.
  let order: Prisma.Sql
  switch (sort) {
    case 'price_asc':
    case 'price_desc':
      order = Prisma.sql`(SELECT MIN(l."priceMinor") FROM "TrackLicenceOption" l WHERE ${Prisma.join(priceClauses, ' AND ')}) ${sort === 'price_asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`} NULLS LAST, t.id ASC`
      break
    case 'newest': order = Prisma.sql`t."publishedAt" DESC, t.id DESC`; break
    case 'most_played': order = Prisma.sql`t."playCount" DESC, t.id DESC`; break
    case 'most_saved': order = Prisma.sql`t."saveCount" DESC, t.id DESC`; break
    default: order = Prisma.sql`t."trendingScore" DESC, t."publishedAt" DESC, t.id DESC`
  }
  return Prisma.sql`SELECT t.id FROM "Track" t WHERE ${Prisma.join(clauses, ' AND ')}
    ORDER BY ${order}
    LIMIT ${take} OFFSET ${offset}`
}

export function pricePageQuery(filters: BeatFilters, terms: string[], sort: 'price_asc' | 'price_desc', take: number, offset: number, owner?: OwnerPriceScope): Prisma.Sql {
  return cataloguePageQuery(filters, terms, sort, take, offset, owner)
}

async function textCandidates(
  terms: string[],
  entityType: SearchEntityType,
  client: DbClient,
): Promise<string[]> {
  const documents = await client.searchDocument.findMany({
    where: {
      entityType,
      isPublic: true,
      // Every term must match: adding a word narrows a search, it never widens it.
      AND: terms.map((term) => ({ keywords: { contains: term, mode: 'insensitive' as const } })),
    },
    select: { entityId: true },
    orderBy: { popularity: 'desc' },
    take: TEXT_CANDIDATE_CAP,
  })
  return documents.map((document) => document.entityId)
}

/**
 * Search across people, beats and services.
 *
 * A blank query is a valid browse: filters and sort still apply, and the
 * document stage is simply skipped.
 */
export async function search(
  query: string,
  options: SearchOptions = {},
  client: DbClient = db,
): Promise<SearchResults> {
  const types = options.types?.length ? options.types : [...SEARCH_ENTITY_TYPES]
  for (const type of types) {
    if (!(SEARCH_ENTITY_TYPES as readonly string[]).includes(type)) throw badRequest('Unknown search type.')
  }

  const terms = tokenise(query)
  const limit = Math.min(Math.max(options.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT)
  const offset = Math.max(options.offset ?? 0, 0)
  const sort = options.sort ?? 'recommended'
  const filters = options.filters ?? {}

  const hits: SearchHit[] = []
  let facets: SearchFacets = { genres: [], moods: [], instruments: [], locations: [] }
  let hasMore = false

  if (types.includes('BEAT')) {
    const isPriceSort = sort === 'price_asc' || sort === 'price_desc'
    const where = buildTrackWhere(filters, null)
    let rows: TrackRow[]
    if (isPriceSort || terms.length) {
      const ids = await client.$queryRaw<{ id: string }[]>(cataloguePageQuery(filters, terms, sort, limit + 1, offset))
      const found = await client.track.findMany({ where: { ...where, id: { in: ids.map(row => row.id) } }, select: trackSelect })
      const byId = new Map(found.map(row => [row.id, row]))
      rows = ids.flatMap(row => { const track = byId.get(row.id); return track ? [track] : [] })
    } else {
      rows = await client.track.findMany({ where, select: trackSelect, orderBy: trackOrderBy(sort), take: limit + 1, skip: offset })
    }
    facets = buildFacets(rows)
    hasMore = rows.length > limit
    hits.push(...rows.slice(0, limit).map(row => toBeatHit(row, filters.currency)))
  }

  if (types.includes('PERSON')) {
    const candidates = terms.length > 0 ? await textCandidates(terms, 'PERSON', client) : null
    if (!candidates || candidates.length > 0) {
      const people = await client.user.findMany({
        where: {
          deletedAt: null,
          status: 'ACTIVE',
          ...(candidates ? { id: { in: candidates } } : {}),
          ...(filters.producerCity || filters.producerCountry || filters.genres?.length
            ? {
                profile: {
                  ...(filters.producerCity
                    ? { city: { equals: filters.producerCity, mode: 'insensitive' as const } }
                    : {}),
                  ...(filters.producerCountry
                    ? { country: { equals: filters.producerCountry, mode: 'insensitive' as const } }
                    : {}),
                  ...(filters.genres?.length ? { genres: { hasSome: filters.genres } } : {}),
                },
              }
            : {}),
        },
        select: {
          id: true,
          handle: true,
          displayName: true,
          followerCount: true,
          profile: { select: { tagline: true, city: true, country: true, genres: true, avatarAssetId: true } },
        },
        orderBy: [{ followerCount: 'desc' }, { id: 'desc' }],
        take: limit,
      })

      hits.push(
        ...people.map<PersonHit>((user) => ({
          entityType: 'PERSON',
          id: user.id,
          handle: user.handle,
          displayName: user.displayName,
          tagline: user.profile?.tagline ?? null,
          location: locationLabel(user.profile?.city, user.profile?.country),
          genres: user.profile?.genres ?? [],
          followerCount: user.followerCount,
          avatarAssetId: user.profile?.avatarAssetId ?? null,
        })),
      )
    }
  }

  if (types.includes('SERVICE')) {
    const candidates = terms.length > 0 ? await textCandidates(terms, 'SERVICE', client) : null
    if (!candidates || candidates.length > 0) {
      const services = await client.service.findMany({
        where: {
          status: 'ACTIVE',
          deletedAt: null,
          ...(candidates ? { id: { in: candidates } } : {}),
          ...(filters.genres?.length ? { genres: { hasSome: filters.genres } } : {}),
          ...(filters.priceMinMinor !== undefined || filters.priceMaxMinor !== undefined
            ? {
                fromPriceMinor: {
                  ...(filters.priceMinMinor !== undefined ? { gte: filters.priceMinMinor } : {}),
                  ...(filters.priceMaxMinor !== undefined ? { lte: filters.priceMaxMinor } : {}),
                },
              }
            : {}),
          ...(filters.producerCity || filters.producerCountry
            ? {
                provider: {
                  profile: {
                    ...(filters.producerCity
                      ? { city: { equals: filters.producerCity, mode: 'insensitive' as const } }
                      : {}),
                    ...(filters.producerCountry
                      ? { country: { equals: filters.producerCountry, mode: 'insensitive' as const } }
                      : {}),
                  },
                },
              }
            : {}),
        },
        select: {
          id: true,
          slug: true,
          title: true,
          category: true,
          fromPriceMinor: true,
          currency: true,
          deliveryDays: true,
          orderCount: true,
          provider: {
            select: {
              id: true,
              handle: true,
              displayName: true,
              profile: { select: { city: true, country: true } },
            },
          },
        },
        orderBy:
          sort === 'price_asc'
            ? [{ fromPriceMinor: 'asc' }]
            : sort === 'price_desc'
              ? [{ fromPriceMinor: 'desc' }]
              : sort === 'newest'
                ? [{ createdAt: 'desc' }]
                : [{ orderCount: 'desc' }, { id: 'desc' }],
        take: limit,
      })

      hits.push(
        ...services.map<ServiceHit>((service) => ({
          entityType: 'SERVICE',
          id: service.id,
          slug: service.slug,
          title: service.title,
          category: service.category,
          provider: {
            id: service.provider.id,
            handle: service.provider.handle,
            displayName: service.provider.displayName,
            location: locationLabel(service.provider.profile?.city, service.provider.profile?.country),
          },
          fromPriceMinor: service.fromPriceMinor,
          currency: service.currency,
          deliveryDays: service.deliveryDays,
        })),
      )
    }
  }

  return { query, hits, facets, hasMore }
}

// ---------------------------------------------------------------------------
// Autocomplete
// ---------------------------------------------------------------------------

export interface AutocompleteSuggestion {
  entityType: SearchEntityType
  entityId: string
  title: string
  subtitle: string | null
  location: string | null
}

export interface AutocompleteResults {
  BEATS: AutocompleteSuggestion[]
  PRODUCERS: AutocompleteSuggestion[]
  SERVICES: AutocompleteSuggestion[]
}

const AUTOCOMPLETE_PER_GROUP = 5
const MIN_PREFIX_LENGTH = 2

/**
 * Prefix suggestions, grouped for the dropdown.
 *
 * `keywords` is a space-joined token list, so a prefix at the start of any word
 * is either the start of the column or preceded by a space — two indexed
 * patterns, no leading-wildcard scan of the whole haystack. The three groups are
 * queried in parallel so one crowded group cannot starve the others of slots.
 */
export async function autocomplete(prefix: string, client: DbClient = db): Promise<AutocompleteResults> {
  const empty: AutocompleteResults = { BEATS: [], PRODUCERS: [], SERVICES: [] }
  const term = tokenise(prefix)[0]
  if (!term || term.length < MIN_PREFIX_LENGTH) return empty

  const forType = async (entityType: SearchEntityType): Promise<AutocompleteSuggestion[]> => {
    const rows = await client.searchDocument.findMany({
      where: {
        entityType,
        isPublic: true,
        OR: [
          { keywords: { startsWith: term, mode: 'insensitive' } },
          { keywords: { contains: ` ${term}`, mode: 'insensitive' } },
        ],
      },
      select: { entityType: true, entityId: true, title: true, subtitle: true, location: true },
      orderBy: [{ popularity: 'desc' }, { updatedAt: 'desc' }],
      take: AUTOCOMPLETE_PER_GROUP,
    })
    return rows.map((row) => ({
      entityType: row.entityType as SearchEntityType,
      entityId: row.entityId,
      title: row.title,
      subtitle: row.subtitle,
      location: row.location,
    }))
  }

  const [beats, producers, services] = await Promise.all([
    forType('BEAT'),
    forType('PERSON'),
    forType('SERVICE'),
  ])

  return { BEATS: beats, PRODUCERS: producers, SERVICES: services }
}

// ---------------------------------------------------------------------------
// Recommendations
// ---------------------------------------------------------------------------

export type RecommendationReasonCode =
  | 'FOLLOWED_PRODUCER'
  | 'SAVED_GENRE'
  | 'PROFILE_GENRE'
  | 'SAME_LOCATION'
  | 'MUTUAL_CONNECTIONS'
  | 'TRENDING'

export interface RecommendationReason {
  code: RecommendationReasonCode
  /** Shown to the user verbatim. If it cannot be explained, it is not shown. */
  text: string
}

export interface Recommendation {
  hit: BeatHit
  score: number
  reasons: RecommendationReason[]
}

const REASON_WEIGHTS: Record<RecommendationReasonCode, number> = {
  FOLLOWED_PRODUCER: 5,
  SAVED_GENRE: 4,
  PROFILE_GENRE: 2,
  MUTUAL_CONNECTIONS: 3,
  SAME_LOCATION: 2,
  TRENDING: 1,
}

/**
 * Explainable beat recommendations.
 *
 * Every signal is either something the viewer did themselves (follows, saves,
 * their own stated genres and city) or a public aggregate (trending score).
 * Nothing is inferred from other people's private behaviour, and nothing is
 * cross-referenced off-platform — so every result can carry a reason a person
 * would recognise, and a reason nobody has to feel watched by.
 *
 * A candidate that ends up with no reason is dropped rather than shown with a
 * vague label.
 */
export async function recommendBeats(
  actor: SessionUser | null,
  limit = 12,
  client: DbClient = db,
): Promise<Recommendation[]> {
  const take = Math.min(Math.max(limit, 1), MAX_LIMIT)

  if (!actor) {
    const rows = await client.track.findMany({
      where: { status: 'PUBLISHED', deletedAt: null },
      select: trackSelect,
      orderBy: [{ trendingScore: 'desc' }, { publishedAt: 'desc' }],
      take,
    })
    return rows.map((row) => ({
      hit: toBeatHit(row),
      score: REASON_WEIGHTS.TRENDING,
      reasons: [{ code: 'TRENDING', text: 'Trending on Roro right now' }],
    }))
  }

  const [follows, savedTracks, profile, myConnections] = await Promise.all([
    client.follow.findMany({
      where: { followerId: actor.id },
      select: { followingId: true, following: { select: { displayName: true } } },
      take: 200,
    }),
    client.savedTrack.findMany({
      where: { userId: actor.id },
      select: { trackId: true, track: { select: { genre: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
    client.profile.findUnique({
      where: { userId: actor.id },
      select: { genres: true, city: true, country: true },
    }),
    client.connection.findMany({
      where: { status: 'ACCEPTED', OR: [{ requesterId: actor.id }, { addresseeId: actor.id }] },
      select: { requesterId: true, addresseeId: true },
      take: 500,
    }),
  ])

  const followedNames = new Map(follows.map((f) => [f.followingId, f.following.displayName]))
  const savedTrackIds = new Set(savedTracks.map((s) => s.trackId))

  const savedGenreCounts = new Map<string, number>()
  for (const saved of savedTracks) {
    const genre = saved.track.genre
    if (genre) savedGenreCounts.set(genre, (savedGenreCounts.get(genre) ?? 0) + 1)
  }
  const savedGenres = [...savedGenreCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([genre]) => genre)

  const profileGenres = (profile?.genres ?? []).slice(0, 5)
  const myConnectionIds = new Set(
    myConnections.map((c) => (c.requesterId === actor.id ? c.addresseeId : c.requesterId)),
  )

  const baseWhere: Prisma.TrackWhereInput = {
    status: 'PUBLISHED',
    deletedAt: null,
    producerId: { not: actor.id },
    ...(savedTrackIds.size > 0 ? { id: { notIn: [...savedTrackIds] } } : {}),
  }

  const [fromFollowed, fromSavedGenres, fromProfileGenres, fromLocation, trending] = await Promise.all([
    followedNames.size > 0
      ? client.track.findMany({
          where: { ...baseWhere, producerId: { in: [...followedNames.keys()] } },
          select: trackSelect,
          orderBy: [{ publishedAt: 'desc' }],
          take: take * 2,
        })
      : Promise.resolve([]),
    savedGenres.length > 0
      ? client.track.findMany({
          where: { ...baseWhere, OR: caseInsensitiveAnyOf(savedGenres).map((genre) => ({ genre })) },
          select: trackSelect,
          orderBy: [{ trendingScore: 'desc' }],
          take: take * 2,
        })
      : Promise.resolve([]),
    profileGenres.length > 0
      ? client.track.findMany({
          where: { ...baseWhere, OR: caseInsensitiveAnyOf(profileGenres).map((genre) => ({ genre })) },
          select: trackSelect,
          orderBy: [{ trendingScore: 'desc' }],
          take: take * 2,
        })
      : Promise.resolve([]),
    profile?.city
      ? client.track.findMany({
          where: { ...baseWhere, producer: { profile: { city: { equals: profile.city, mode: 'insensitive' } } } },
          select: trackSelect,
          orderBy: [{ trendingScore: 'desc' }],
          take: take * 2,
        })
      : Promise.resolve([]),
    client.track.findMany({
      where: baseWhere,
      select: trackSelect,
      orderBy: [{ trendingScore: 'desc' }, { publishedAt: 'desc' }],
      take,
    }),
  ])

  const candidates = new Map<string, TrackRow>()
  const reasons = new Map<string, Map<RecommendationReasonCode, RecommendationReason>>()

  const addReason = (track: TrackRow, reason: RecommendationReason) => {
    candidates.set(track.id, track)
    const forTrack = reasons.get(track.id) ?? new Map<RecommendationReasonCode, RecommendationReason>()
    if (!forTrack.has(reason.code)) forTrack.set(reason.code, reason)
    reasons.set(track.id, forTrack)
  }

  for (const track of fromFollowed) {
    const name = followedNames.get(track.producer.id)
    if (name) addReason(track, { code: 'FOLLOWED_PRODUCER', text: `Because you follow ${name}` })
  }
  for (const track of fromSavedGenres) {
    if (track.genre) addReason(track, { code: 'SAVED_GENRE', text: `Because you save ${track.genre} beats` })
  }
  for (const track of fromProfileGenres) {
    if (track.genre) addReason(track, { code: 'PROFILE_GENRE', text: `${track.genre} is in your profile` })
  }
  for (const track of fromLocation) {
    if (profile?.city) {
      addReason(track, { code: 'SAME_LOCATION', text: `Popular with artists in ${profile.city}` })
    }
  }

  // Mutual connections, counted only among producers already in the candidate
  // set — a viewer's own graph intersected with a public one, nothing wider.
  const producerIds = [...new Set([...candidates.values()].map((track) => track.producer.id))]
  if (producerIds.length > 0 && myConnectionIds.size > 0) {
    const theirConnections = await client.connection.findMany({
      where: {
        status: 'ACCEPTED',
        OR: [{ requesterId: { in: producerIds } }, { addresseeId: { in: producerIds } }],
      },
      select: { requesterId: true, addresseeId: true },
      take: 2_000,
    })

    const mutualsByProducer = new Map<string, number>()
    for (const connection of theirConnections) {
      for (const [self, other] of [
        [connection.requesterId, connection.addresseeId],
        [connection.addresseeId, connection.requesterId],
      ] as const) {
        if (!producerIds.includes(self)) continue
        if (other === actor.id || !myConnectionIds.has(other)) continue
        mutualsByProducer.set(self, (mutualsByProducer.get(self) ?? 0) + 1)
      }
    }

    for (const track of candidates.values()) {
      const mutuals = mutualsByProducer.get(track.producer.id) ?? 0
      if (mutuals > 0) {
        addReason(track, {
          code: 'MUTUAL_CONNECTIONS',
          text: `${mutuals} mutual connection${mutuals === 1 ? '' : 's'}`,
        })
      }
    }
  }

  // Trending fills the tail only when personal signals ran out, so a new
  // account still gets results and still gets told why.
  if (candidates.size < take) {
    for (const track of trending) {
      if (candidates.has(track.id)) continue
      addReason(track, { code: 'TRENDING', text: 'Trending on Roro right now' })
    }
  }

  return [...candidates.values()]
    .map((track) => {
      const trackReasons = [...(reasons.get(track.id)?.values() ?? [])]
      const score = trackReasons.reduce((total, reason) => total + REASON_WEIGHTS[reason.code], 0)
      return { hit: toBeatHit(track), score, reasons: trackReasons }
    })
    .filter((recommendation) => recommendation.reasons.length > 0)
    .sort((a, b) => b.score - a.score || b.hit.playCount - a.hit.playCount)
    .slice(0, take)
}
