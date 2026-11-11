import 'server-only'
import type { Prisma, PrismaClient, SampleDeclaration, Track, TrackStatus } from '@/generated/prisma'
import { canSell, hasStaffRole, type SessionUser } from '@/lib/auth'
import { db, type DbClient, type Tx } from '@/lib/db'
import { badRequest, conflict, forbidden, notFound, preconditionFailed } from '@/lib/errors'
import { slugify } from '@/lib/handles'
import {
  indexEntity,
  removeFromIndex,
  search,
  pricePageQuery,
  buildTrackWhere,
  SEARCH_SORTS,
  type BeatFilters,
  type SearchSort,
} from './search-service'

/**
 * Tracks (beats).
 *
 * A track's lifecycle is owned here and nowhere else. Two rules shape the file:
 *
 *   * **Status is never taken from a caller.** There is no input shape below
 *     that carries a `status`; every transition is a named function with its
 *     own preconditions, so "publish" cannot be reached by writing a field.
 *   * **Publishing asserts, it does not assume.** A track is publishable only
 *     when a processed preview exists and at least one licence tier is active.
 *     A listing that plays nothing, or that a buyer cannot buy, is a broken
 *     promise on a marketplace, so the write is refused rather than repaired
 *     later by a job.
 *
 * `User.trackCount` is recomputed from the rows it counts inside the same
 * transaction as the change, rather than incremented — a counter that drifts on
 * a marketplace profile is a number nobody can trust afterwards.
 */

// Mirrors the helper in payment-service: Postgres has no nested transactions,
// so a service composing inside a caller's transaction must join it rather than
// open a second one. (Worth lifting into @/lib/db, which this agent cannot edit.)
function hasTransaction(client: DbClient): client is PrismaClient {
  return typeof (client as PrismaClient).$transaction === 'function'
}

async function inTransaction<T>(client: DbClient, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (hasTransaction(client)) return client.$transaction(fn)
  return fn(client as Tx)
}

// ---------------------------------------------------------------------------
// Input shapes
// ---------------------------------------------------------------------------

export interface CreateTrackInput {
  title: string
  description?: string | null
  bpm?: number | null
  musicalKey?: string | null
  genre?: string | null
  subgenre?: string | null
  mood?: string | null
  tags?: string[]
  instruments?: string[]
  isInstrumental?: boolean
  hasVocals?: boolean
  isExplicit?: boolean
  sampleDeclaration?: SampleDeclaration
  sampleNotes?: string | null
  artworkAssetId?: string | null
  allowComments?: boolean
  allowOffers?: boolean
}

export type UpdateTrackInput = Partial<CreateTrackInput>

const TITLE_MAX = 120
const SLUG_MAX = 60
const MAX_SLUG_ATTEMPTS = 25

/** Statuses a producer can move a track out of. `TAKEN_DOWN` is moderation's. */
const PRODUCER_MUTABLE: readonly TrackStatus[] = [
  'DRAFT',
  'PROCESSING',
  'PUBLISHED',
  'UNLISTED',
  'ARCHIVED',
]

// ---------------------------------------------------------------------------
// Slugs
// ---------------------------------------------------------------------------

/**
 * A unique slug for a title. `Track.slug` is globally unique, so a collision is
 * resolved with a numeric suffix and then, if the space is genuinely crowded,
 * with a random one — the loop is bounded so a hostile title cannot spin here.
 */
export async function generateUniqueSlug(
  title: string,
  client: DbClient = db,
  excludeTrackId?: string,
): Promise<string> {
  const base = slugify(title, SLUG_MAX)

  for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt += 1) {
    const candidate =
      attempt === 0
        ? base
        : attempt < 20
          ? `${base.slice(0, SLUG_MAX - 4)}-${attempt + 1}`
          : `${base.slice(0, SLUG_MAX - 7)}-${Math.random().toString(36).slice(2, 8)}`

    const existing = await client.track.findUnique({
      where: { slug: candidate },
      select: { id: true },
    })
    if (!existing || existing.id === excludeTrackId) return candidate
  }

  throw conflict('Could not derive a unique link for this title. Try a different title.')
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/**
 * Load a track the actor is allowed to mutate. The ownership test is part of
 * the query, so this can never return somebody else's row for editing.
 */
async function loadOwnTrack(
  actor: SessionUser,
  trackId: string,
  client: DbClient,
): Promise<Track> {
  const track = await client.track.findFirst({
    where: { id: trackId, producerId: actor.id, deletedAt: null },
  })
  if (!track) throw notFound('Track not found.')
  if (track.status === 'TAKEN_DOWN') {
    throw preconditionFailed('This track has been taken down and cannot be edited.')
  }
  return track
}

/**
 * Recompute the producer's public catalogue size from the rows it counts.
 *
 * Exported because licensing and checkout can also unlist a track — an
 * exclusive sale withdraws it — and the counter must be corrected in whichever
 * transaction did that, not by a later sweep.
 */
export async function syncPublishedTrackCount(tx: Tx, producerId: string): Promise<void> {
  const trackCount = await tx.track.count({
    where: { producerId, status: 'PUBLISHED', deletedAt: null },
  })
  await tx.user.update({ where: { id: producerId }, data: { trackCount } })
}

function sanitiseList(values: string[] | undefined, max: number): string[] | undefined {
  if (!values) return undefined
  const cleaned = [...new Set(values.map((value) => value.trim()).filter(Boolean))]
  if (cleaned.length > max) throw badRequest(`Use at most ${max} entries.`)
  return cleaned
}

/**
 * Fields a producer may set, mapped explicitly. A request body is never spread
 * into a Prisma `data` object — that is what stops a caller writing `status`,
 * `playCount` or `producerId`.
 */
function toTrackData(input: UpdateTrackInput): Prisma.TrackUpdateInput {
  const data: Prisma.TrackUpdateInput = {}

  if (input.title !== undefined) {
    const title = input.title.trim()
    if (title.length === 0) throw badRequest('A track needs a title.')
    if (title.length > TITLE_MAX) throw badRequest(`Titles must be at most ${TITLE_MAX} characters.`)
    data.title = title
  }
  if (input.description !== undefined) data.description = input.description?.trim() || null
  if (input.bpm !== undefined) {
    if (input.bpm !== null && (!Number.isInteger(input.bpm) || input.bpm < 40 || input.bpm > 300)) {
      throw badRequest('BPM must be a whole number between 40 and 300.')
    }
    data.bpm = input.bpm
  }
  if (input.musicalKey !== undefined) data.musicalKey = input.musicalKey?.trim() || null
  if (input.genre !== undefined) data.genre = input.genre?.trim() || null
  if (input.subgenre !== undefined) data.subgenre = input.subgenre?.trim() || null
  if (input.mood !== undefined) data.mood = input.mood?.trim() || null
  if (input.tags !== undefined) data.tags = sanitiseList(input.tags, 15)
  if (input.instruments !== undefined) data.instruments = sanitiseList(input.instruments, 15)
  if (input.isInstrumental !== undefined) data.isInstrumental = input.isInstrumental
  if (input.hasVocals !== undefined) data.hasVocals = input.hasVocals
  if (input.isExplicit !== undefined) data.isExplicit = input.isExplicit
  if (input.sampleDeclaration !== undefined) data.sampleDeclaration = input.sampleDeclaration
  if (input.sampleNotes !== undefined) data.sampleNotes = input.sampleNotes?.trim() || null
  if (input.allowComments !== undefined) data.allowComments = input.allowComments
  if (input.allowOffers !== undefined) data.allowOffers = input.allowOffers
  if (input.artworkAssetId !== undefined) {
    data.artworkAsset = input.artworkAssetId
      ? { connect: { id: input.artworkAssetId } }
      : { disconnect: true }
  }

  return data
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

/** Create a draft. A track is never born public. */
export async function createTrack(
  actor: SessionUser,
  input: CreateTrackInput,
  client: DbClient = db,
): Promise<Track> {
  if (!canSell(actor)) {
    throw forbidden('Switch your account to a producer account to upload tracks.')
  }

  const data = toTrackData(input)
  if (typeof data.title !== 'string') throw badRequest('A track needs a title.')

  const slug = await generateUniqueSlug(data.title, client)

  return inTransaction(client, async (tx) => {
    const track = await tx.track.create({
      data: {
        producerId: actor.id,
        slug,
        title: data.title as string,
        description: (data.description as string | null) ?? null,
        bpm: (data.bpm as number | null) ?? null,
        musicalKey: (data.musicalKey as string | null) ?? null,
        genre: (data.genre as string | null) ?? null,
        subgenre: (data.subgenre as string | null) ?? null,
        mood: (data.mood as string | null) ?? null,
        tags: input.tags ? (sanitiseList(input.tags, 15) ?? []) : [],
        instruments: input.instruments ? (sanitiseList(input.instruments, 15) ?? []) : [],
        isInstrumental: input.isInstrumental ?? true,
        hasVocals: input.hasVocals ?? false,
        isExplicit: input.isExplicit ?? false,
        sampleDeclaration: input.sampleDeclaration ?? 'NOT_DECLARED',
        sampleNotes: input.sampleNotes?.trim() || null,
        allowComments: input.allowComments ?? true,
        allowOffers: input.allowOffers ?? true,
        ...(input.artworkAssetId ? { artworkAssetId: input.artworkAssetId } : {}),
        // Status is a literal here. There is no path by which a caller sets it.
        status: 'DRAFT',
      },
    })
    return track
  })
}

export async function updateTrack(
  actor: SessionUser,
  trackId: string,
  input: UpdateTrackInput,
  client: DbClient = db,
): Promise<Track> {
  const existing = await loadOwnTrack(actor, trackId, client)
  const data = toTrackData(input)

  return inTransaction(client, async (tx) => {
    const track = await tx.track.update({ where: { id: existing.id }, data })
    // The public index must never keep describing the previous edit.
    await indexEntity('BEAT', track.id, tx)
    return track
  })
}

export interface PublishBlocker {
  code: 'NO_PREVIEW' | 'PREVIEW_NOT_READY' | 'NO_ACTIVE_LICENCE' | 'EXCLUSIVE_SOLD' | 'TAKEN_DOWN'
  message: string
}

/**
 * Why a track cannot go public yet. Pure enough to unit-test, and exported so
 * the editor can show the same list the write path enforces — a disabled
 * publish button and a rejected publish must agree on the reason.
 */
export function publishBlockers(track: {
  status: TrackStatus
  previewAsset: { status: string } | null
  activeLicenceOptionCount: number
  exclusiveSoldAt: Date | null
}): PublishBlocker[] {
  const blockers: PublishBlocker[] = []

  if (track.status === 'TAKEN_DOWN') {
    blockers.push({ code: 'TAKEN_DOWN', message: 'This track has been taken down.' })
  }
  if (!track.previewAsset) {
    blockers.push({
      code: 'NO_PREVIEW',
      message: 'Upload audio first — a published track must have a playable preview.',
    })
  } else if (track.previewAsset.status !== 'READY') {
    blockers.push({
      code: 'PREVIEW_NOT_READY',
      message: 'The preview is still being processed. Publishing will be available once it is ready.',
    })
  }
  if (track.activeLicenceOptionCount < 1) {
    blockers.push({
      code: 'NO_ACTIVE_LICENCE',
      message: 'Add at least one active licence tier so buyers have something to buy.',
    })
  }
  if (track.exclusiveSoldAt !== null) {
    blockers.push({
      code: 'EXCLUSIVE_SOLD',
      message: 'The exclusive rights to this track have been sold, so it cannot be listed again.',
    })
  }

  return blockers
}

export async function publishTrack(
  actor: SessionUser,
  trackId: string,
  client: DbClient = db,
): Promise<Track> {
  const track = await client.track.findFirst({
    where: { id: trackId, producerId: actor.id, deletedAt: null },
    include: {
      previewAsset: { select: { status: true } },
      licenceOptions: { where: { isActive: true }, select: { id: true }, take: 1 },
    },
  })
  if (!track) throw notFound('Track not found.')

  const blockers = publishBlockers({
    status: track.status,
    previewAsset: track.previewAsset,
    activeLicenceOptionCount: track.licenceOptions.length,
    exclusiveSoldAt: track.exclusiveSoldAt,
  })
  if (blockers.length > 0) {
    throw preconditionFailed(blockers[0].message, { blockers })
  }

  return inTransaction(client, async (tx) => {
    const published = await tx.track.update({
      where: { id: track.id },
      data: {
        status: 'PUBLISHED',
        // First publication timestamps the catalogue entry; re-publishing an
        // unlisted track keeps its original date so ordering stays honest.
        publishedAt: track.publishedAt ?? new Date(),
      },
    })
    await syncPublishedTrackCount(tx, actor.id)
    await indexEntity('BEAT', published.id, tx)
    return published
  })
}

/**
 * Take a track out of the public catalogue without archiving it. Existing
 * licences are unaffected — an issued agreement does not depend on the listing
 * staying up.
 */
export async function unpublish(
  actor: SessionUser,
  trackId: string,
  client: DbClient = db,
): Promise<Track> {
  const track = await loadOwnTrack(actor, trackId, client)
  if (!PRODUCER_MUTABLE.includes(track.status)) {
    throw preconditionFailed('This track cannot be unpublished.')
  }

  return inTransaction(client, async (tx) => {
    const updated = await tx.track.update({ where: { id: track.id }, data: { status: 'UNLISTED' } })
    await syncPublishedTrackCount(tx, actor.id)
    await indexEntity('BEAT', updated.id, tx)
    return updated
  })
}

export async function archiveTrack(
  actor: SessionUser,
  trackId: string,
  client: DbClient = db,
): Promise<Track> {
  const track = await loadOwnTrack(actor, trackId, client)

  return inTransaction(client, async (tx) => {
    const updated = await tx.track.update({ where: { id: track.id }, data: { status: 'ARCHIVED' } })
    await syncPublishedTrackCount(tx, actor.id)
    await indexEntity('BEAT', updated.id, tx)
    return updated
  })
}

/**
 * Soft-delete. The row survives because issued licences, order items and rights
 * records point at it: a buyer must still be able to show what they bought
 * after the seller removes the listing. Only the listing disappears.
 */
export async function deleteTrack(
  actor: SessionUser,
  trackId: string,
  client: DbClient = db,
): Promise<Track> {
  const isStaff = hasStaffRole(actor, 'MODERATOR')
  const track = await client.track.findFirst({
    where: { id: trackId, deletedAt: null, ...(isStaff ? {} : { producerId: actor.id }) },
  })
  if (!track) throw notFound('Track not found.')

  return inTransaction(client, async (tx) => {
    const deleted = await tx.track.update({
      where: { id: track.id },
      data: { deletedAt: new Date(), status: 'ARCHIVED' },
    })
    // Cart items are not contracts; a deleted track must leave every open cart.
    await tx.cartItem.deleteMany({ where: { trackId: track.id } })
    await syncPublishedTrackCount(tx, track.producerId)
    await removeFromIndex(track.id, tx)
    return deleted
  })
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

const trackDetailInclude = {
  producer: {
    select: {
      id: true,
      handle: true,
      handleDisplay: true,
      displayName: true,
      profile: { select: { city: true, country: true, avatarAssetId: true } },
    },
  },
  licenceOptions: {
    where: { isActive: true },
    orderBy: { position: 'asc' },
    include: { template: { select: { id: true, key: true, name: true, summary: true } } },
  },
  stems: { orderBy: { position: 'asc' } },
  credits: true,
} satisfies Prisma.TrackInclude

export type TrackForViewer = Prisma.TrackGetPayload<{ include: typeof trackDetailInclude }> & {
  viewerIsOwner: boolean
}

/**
 * One track for one viewer.
 *
 * Visibility is a predicate on the query, not a check after loading: a draft
 * belonging to someone else is not "found and hidden", it is not found at all.
 */
export async function getTrackForViewer(
  actor: SessionUser | null,
  selector: { id?: string; slug?: string },
  client: DbClient = db,
): Promise<TrackForViewer> {
  if (!selector.id && !selector.slug) throw badRequest('A track id or slug is required.')
  const isStaff = actor !== null && hasStaffRole(actor, 'MODERATOR')

  const where: Prisma.TrackWhereInput = {
    ...(selector.id ? { id: selector.id } : {}),
    ...(selector.slug ? { slug: selector.slug } : {}),
    ...(isStaff
      ? {}
      : {
          deletedAt: null,
          // Drafts, unlisted and archived tracks resolve only for their owner.
          ...(actor
            ? { OR: [{ status: 'PUBLISHED' as const }, { producerId: actor.id }] }
            : { status: 'PUBLISHED' as const }),
        }),
  }

  const track = await client.track.findFirst({ where, include: trackDetailInclude })
  if (!track) throw notFound('Track not found.')

  return { ...track, viewerIsOwner: actor !== null && track.producerId === actor.id }
}

export type TrackFilters = BeatFilters
export const TRACK_SORTS = SEARCH_SORTS
export type TrackSort = SearchSort

export interface TrackSummary {
  id: string
  slug: string
  title: string
  status: TrackStatus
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
  /** Null when no active tier exists — never a placeholder price. */
  fromPriceMinor: number | null
  currency: string | null
  hasExclusiveAvailable: boolean
}

export interface ListTracksInput {
  /** Free text. Runs through the search index; blank is a valid browse. */
  query?: string
  /** Scope to one producer's catalogue. Required to see anything unpublished. */
  producerId?: string
  /** Honoured only when the actor owns the catalogue or is staff. */
  statuses?: TrackStatus[]
  filters?: TrackFilters
  sort?: TrackSort
  limit?: number
  offset?: number
}

export interface TrackListPage {
  items: TrackSummary[]
  hasMore: boolean
}

const DEFAULT_LIMIT = 24
const MAX_LIMIT = 60

function locationLabel(city?: string | null, country?: string | null): string | null {
  const parts = [city, country].filter((part): part is string => Boolean(part))
  return parts.length > 0 ? parts.join(', ') : null
}

const summarySelect = {
  id: true,
  slug: true,
  title: true,
  status: true,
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

function toSummary(track: Prisma.TrackGetPayload<{ select: typeof summarySelect }>, currency?: string): TrackSummary {
  const available = track.licenceOptions.filter(option => (!option.isExclusive || track.exclusiveSoldAt === null)
    && (!currency || option.currency === currency))
  const cheapest = available.reduce<(typeof track.licenceOptions)[number] | null>(
    (best, option) => (best === null || option.priceMinor < best.priceMinor ? option : best),
    null,
  )
  return {
    id: track.id,
    slug: track.slug,
    title: track.title,
    status: track.status,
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
    fromPriceMinor: cheapest?.priceMinor ?? null,
    currency: cheapest?.currency ?? null,
    hasExclusiveAvailable:
      track.exclusiveSoldAt === null && track.licenceOptions.some((option) => option.isExclusive),
  }
}

function ownerOrderBy(sort: TrackSort): Prisma.TrackOrderByWithRelationInput[] {
  switch (sort) {
    case 'newest':
      return [{ createdAt: 'desc' }, { id: 'desc' }]
    case 'most_played':
      return [{ playCount: 'desc' }, { id: 'desc' }]
    case 'most_saved':
      return [{ saveCount: 'desc' }, { id: 'desc' }]
    case 'trending':
    case 'recommended':
      return [{ trendingScore: 'desc' }, { createdAt: 'desc' }]
    case 'price_asc':
    case 'price_desc':
      // Price pagination uses pricePageQuery before hydration instead.
      return [{ createdAt: 'desc' }]
  }
}

/**
 * Browse the catalogue, or one producer's own catalogue.
 *
 * The public path delegates to `search-service`, which already owns the filter
 * and ranking rules — two implementations of "which beats match" would drift
 * apart within a release. The owner path is a separate query because it is the
 * only one allowed to return unpublished rows.
 */
export async function listTracks(
  actor: SessionUser | null,
  input: ListTracksInput = {},
  client: DbClient = db,
): Promise<TrackListPage> {
  const limit = Math.min(Math.max(input.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT)
  const offset = Math.max(input.offset ?? 0, 0)
  const sort = input.sort ?? 'recommended'
  const filters = input.filters ?? {}

  const isOwnCatalogue = Boolean(
    input.producerId &&
      actor &&
      (input.producerId === actor.id || hasStaffRole(actor, 'MODERATOR')),
  )

  if (!isOwnCatalogue) {
    const results = await search(
      input.query ?? '',
      {
        types: ['BEAT'],
        filters: {
          ...filters,
          ...(input.producerId ? { producerId: input.producerId } : {}),
        },
        sort,
        limit,
        offset,
      },
      client,
    )
    const items = results.hits
      .filter((hit) => hit.entityType === 'BEAT')
      .map<TrackSummary>((hit) => ({
        id: hit.id,
        slug: hit.slug,
        title: hit.title,
        status: 'PUBLISHED',
        producer: hit.producer,
        bpm: hit.bpm,
        musicalKey: hit.musicalKey,
        genre: hit.genre,
        mood: hit.mood,
        instruments: hit.instruments,
        durationSeconds: hit.durationSeconds,
        isInstrumental: hit.isInstrumental,
        hasVocals: hit.hasVocals,
        artworkAssetId: hit.artworkAssetId,
        playCount: hit.playCount,
        saveCount: hit.saveCount,
        fromPriceMinor: hit.fromPriceMinor,
        currency: hit.currency,
        hasExclusiveAvailable: hit.hasExclusiveAvailable,
      }))

    return { items, hasMore: results.hasMore }
  }

  const statuses = input.statuses?.length ? input.statuses : undefined
  if (sort === 'price_asc' || sort === 'price_desc') {
    const ids = await client.$queryRaw<{ id: string }[]>(pricePageQuery(filters, [], sort, limit + 1, offset,
      { producerId: input.producerId!, statuses, titleQuery: input.query }))
    // Hydration remains owner-scoped even if rows change between the queries.
    const found = await client.track.findMany({ where: { id: { in: ids.map(row => row.id) },
      producerId: input.producerId, deletedAt: null, ...(statuses ? { status: { in: statuses } } : {}) }, select: summarySelect })
    const byId = new Map(found.map(row => [row.id, row]))
    const ordered = ids.flatMap(row => { const track = byId.get(row.id); return track ? [track] : [] })
    return { items: ordered.slice(0, limit).map(row => toSummary(row, filters.currency)), hasMore: ordered.length > limit }
  }
  const rows = await client.track.findMany({
    where: buildTrackWhere(filters, null, { producerId: input.producerId!, statuses, titleQuery: input.query }),
    select: summarySelect,
    orderBy: ownerOrderBy(sort),
    take: limit + 1,
    skip: offset,
  })

  const hasMore = rows.length > limit
  const items = (hasMore ? rows.slice(0, limit) : rows).map(row => toSummary(row, filters.currency))
  return { items, hasMore }
}
