import 'server-only'
import type { Collection, Licence, Prisma, PrismaClient, SavedProducer } from '@/generated/prisma'
import { hasStaffRole, type SessionUser } from '@/lib/auth'
import { randomToken } from '@/lib/crypto'
import { db, type DbClient, type Tx } from '@/lib/db'
import { badRequest, conflict, notFound } from '@/lib/errors'
import { slugify } from '@/lib/handles'

/**
 * Library: saves, collections and everything a user has bought.
 *
 * Two things this file is careful about:
 *
 *   * **Counters move with their rows.** `Track.saveCount` changes in the same
 *     transaction as the `SavedTrack` row, and only when the row actually
 *     changed — a double-tapped save button increments nothing the second time,
 *     because the insert is what decides, not the request.
 *   * **Visibility is a predicate.** A private collection is not loaded and then
 *     hidden; the query cannot return it unless the viewer owns it, it is
 *     public, or they hold its share token.
 */

function hasTransaction(client: DbClient): client is PrismaClient {
  return typeof (client as PrismaClient).$transaction === 'function'
}

async function inTransaction<T>(client: DbClient, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (hasTransaction(client)) return client.$transaction(fn)
  return fn(client as Tx)
}

const NAME_MAX = 80
const DESCRIPTION_MAX = 500
const MAX_COLLECTIONS = 200
const MAX_ITEMS_PER_COLLECTION = 500
const SLUG_MAX = 60

// ---------------------------------------------------------------------------
// Saved tracks
// ---------------------------------------------------------------------------

export interface SaveResult {
  saved: boolean
  saveCount: number
}

/**
 * Save a track. Idempotent: saving twice is one save, and the counter only
 * moves when a row was really inserted.
 */
export async function saveTrack(
  actor: SessionUser,
  trackId: string,
  client: DbClient = db,
): Promise<SaveResult> {
  const track = await client.track.findFirst({
    where: { id: trackId, deletedAt: null, status: { in: ['PUBLISHED', 'UNLISTED'] } },
    select: { id: true },
  })
  if (!track) throw notFound('Track not found.')

  return inTransaction(client, async (tx) => {
    const created = await tx.savedTrack.createMany({
      data: [{ userId: actor.id, trackId: track.id }],
      skipDuplicates: true,
    })
    const updated =
      created.count > 0
        ? await tx.track.update({
            where: { id: track.id },
            data: { saveCount: { increment: 1 } },
            select: { saveCount: true },
          })
        : await tx.track.findUniqueOrThrow({
            where: { id: track.id },
            select: { saveCount: true },
          })

    return { saved: true, saveCount: updated.saveCount }
  })
}

export async function unsaveTrack(
  actor: SessionUser,
  trackId: string,
  client: DbClient = db,
): Promise<SaveResult> {
  return inTransaction(client, async (tx) => {
    const removed = await tx.savedTrack.deleteMany({ where: { userId: actor.id, trackId } })
    const track = removed.count > 0
      ? await tx.track.update({
          where: { id: trackId },
          // Guarded by `removed.count`, so the counter can only fall by the
          // number of rows that actually disappeared.
          data: { saveCount: { decrement: removed.count } },
          select: { saveCount: true },
        })
      : await tx.track.findUnique({ where: { id: trackId }, select: { saveCount: true } })

    if (!track) throw notFound('Track not found.')
    return { saved: false, saveCount: Math.max(track.saveCount, 0) }
  })
}

export async function saveProducer(
  actor: SessionUser,
  producerId: string,
  note: string | null = null,
  client: DbClient = db,
): Promise<SavedProducer> {
  if (producerId === actor.id) throw badRequest('You do not need to save yourself.')
  const producer = await client.user.findFirst({
    where: { id: producerId, deletedAt: null },
    select: { id: true },
  })
  if (!producer) throw notFound('Producer not found.')

  return client.savedProducer.upsert({
    where: { userId_producerId: { userId: actor.id, producerId } },
    create: { userId: actor.id, producerId, note: note?.trim() || null },
    update: { note: note?.trim() || null },
  })
}

export async function unsaveProducer(
  actor: SessionUser,
  producerId: string,
  client: DbClient = db,
): Promise<void> {
  await client.savedProducer.deleteMany({ where: { userId: actor.id, producerId } })
}

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

export interface CreateCollectionInput {
  name: string
  description?: string | null
  isPublic?: boolean
}

export type UpdateCollectionInput = Partial<CreateCollectionInput>

async function uniqueCollectionSlug(
  ownerId: string,
  name: string,
  client: DbClient,
  excludeId?: string,
): Promise<string> {
  const base = slugify(name, SLUG_MAX)
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const candidate =
      attempt === 0
        ? base
        : attempt < 20
          ? `${base.slice(0, SLUG_MAX - 4)}-${attempt + 1}`
          : `${base.slice(0, SLUG_MAX - 7)}-${Math.random().toString(36).slice(2, 8)}`
    const existing = await client.collection.findUnique({
      where: { ownerId_slug: { ownerId, slug: candidate } },
      select: { id: true },
    })
    if (!existing || existing.id === excludeId) return candidate
  }
  throw conflict('Could not derive a unique link for that name.')
}

function assertCollectionInput(input: UpdateCollectionInput): void {
  if (input.name !== undefined) {
    const name = input.name.trim()
    if (name.length === 0) throw badRequest('Give the collection a name.')
    if (name.length > NAME_MAX) throw badRequest(`Names must be at most ${NAME_MAX} characters.`)
  }
  if (input.description !== undefined && (input.description?.length ?? 0) > DESCRIPTION_MAX) {
    throw badRequest(`Descriptions must be at most ${DESCRIPTION_MAX} characters.`)
  }
}

export async function createCollection(
  actor: SessionUser,
  input: CreateCollectionInput,
  client: DbClient = db,
): Promise<Collection> {
  assertCollectionInput(input)
  const count = await client.collection.count({ where: { ownerId: actor.id } })
  if (count >= MAX_COLLECTIONS) throw badRequest('You have reached the collection limit.')

  const name = input.name.trim()
  const slug = await uniqueCollectionSlug(actor.id, name, client)

  return client.collection.create({
    data: {
      ownerId: actor.id,
      slug,
      name,
      description: input.description?.trim() || null,
      isPublic: input.isPublic ?? false,
    },
  })
}

export async function updateCollection(
  actor: SessionUser,
  collectionId: string,
  input: UpdateCollectionInput,
  client: DbClient = db,
): Promise<Collection> {
  assertCollectionInput(input)
  const collection = await client.collection.findFirst({
    where: { id: collectionId, ownerId: actor.id },
  })
  if (!collection) throw notFound('Collection not found.')

  const name = input.name?.trim()
  return client.collection.update({
    where: { id: collection.id },
    data: {
      ...(name ? { name } : {}),
      // The link only changes when the name does, so a shared URL keeps working
      // through a description edit.
      ...(name && name !== collection.name
        ? { slug: await uniqueCollectionSlug(actor.id, name, client, collection.id) }
        : {}),
      ...(input.description !== undefined ? { description: input.description?.trim() || null } : {}),
      ...(input.isPublic !== undefined ? { isPublic: input.isPublic } : {}),
    },
  })
}

export async function deleteCollection(
  actor: SessionUser,
  collectionId: string,
  client: DbClient = db,
): Promise<void> {
  const deleted = await client.collection.deleteMany({
    where: { id: collectionId, ownerId: actor.id },
  })
  if (deleted.count === 0) throw notFound('Collection not found.')
}

async function requireOwnCollection(
  actor: SessionUser,
  collectionId: string,
  client: DbClient,
): Promise<Collection> {
  const collection = await client.collection.findFirst({
    where: { id: collectionId, ownerId: actor.id },
  })
  if (!collection) throw notFound('Collection not found.')
  return collection
}

/** Recount from the rows, in the same transaction that changed them. */
async function syncItemCount(tx: Tx, collectionId: string): Promise<number> {
  const itemCount = await tx.collectionItem.count({ where: { collectionId } })
  await tx.collection.update({ where: { id: collectionId }, data: { itemCount } })
  return itemCount
}

export async function addToCollection(
  actor: SessionUser,
  input: { collectionId: string; trackId: string; note?: string | null },
  client: DbClient = db,
): Promise<Collection> {
  const collection = await requireOwnCollection(actor, input.collectionId, client)
  const track = await client.track.findFirst({
    where: { id: input.trackId, deletedAt: null },
    select: { id: true },
  })
  if (!track) throw notFound('Track not found.')

  return inTransaction(client, async (tx) => {
    const existing = await tx.collectionItem.count({ where: { collectionId: collection.id } })
    if (existing >= MAX_ITEMS_PER_COLLECTION) {
      throw badRequest('This collection is full.')
    }

    const last = await tx.collectionItem.findFirst({
      where: { collectionId: collection.id },
      orderBy: { position: 'desc' },
      select: { position: true },
    })

    await tx.collectionItem.upsert({
      where: {
        collectionId_trackId: { collectionId: collection.id, trackId: track.id },
      },
      create: {
        collectionId: collection.id,
        trackId: track.id,
        position: (last?.position ?? -1) + 1,
        note: input.note?.trim() || null,
      },
      update: { note: input.note?.trim() || null },
    })

    await syncItemCount(tx, collection.id)
    return tx.collection.findUniqueOrThrow({ where: { id: collection.id } })
  })
}

export async function removeFromCollection(
  actor: SessionUser,
  input: { collectionId: string; trackId: string },
  client: DbClient = db,
): Promise<Collection> {
  const collection = await requireOwnCollection(actor, input.collectionId, client)

  return inTransaction(client, async (tx) => {
    await tx.collectionItem.deleteMany({
      where: { collectionId: collection.id, trackId: input.trackId },
    })
    await syncItemCount(tx, collection.id)
    return tx.collection.findUniqueOrThrow({ where: { id: collection.id } })
  })
}

/**
 * Reorder a collection.
 *
 * The caller sends the track ids in their new order. Ids that are not in the
 * collection are rejected rather than ignored, because a silently dropped id
 * means the order the user sees next is not the one they arranged.
 */
export async function reorder(
  actor: SessionUser,
  input: { collectionId: string; orderedTrackIds: string[] },
  client: DbClient = db,
): Promise<Collection> {
  const collection = await requireOwnCollection(actor, input.collectionId, client)
  const unique = [...new Set(input.orderedTrackIds)]
  if (unique.length !== input.orderedTrackIds.length) {
    throw badRequest('The new order lists the same track twice.')
  }

  return inTransaction(client, async (tx) => {
    const items = await tx.collectionItem.findMany({
      where: { collectionId: collection.id },
      select: { id: true, trackId: true },
    })
    const byTrack = new Map(items.map((item) => [item.trackId, item.id]))

    for (const trackId of unique) {
      if (!byTrack.has(trackId)) throw badRequest('That track is not in this collection.')
    }

    for (const [index, trackId] of unique.entries()) {
      await tx.collectionItem.update({
        where: { id: byTrack.get(trackId) as string },
        data: { position: index },
      })
    }
    // Anything the caller did not mention keeps its relative order behind the
    // explicitly ordered block.
    const untouched = items.filter((item) => !unique.includes(item.trackId))
    for (const [index, item] of untouched.entries()) {
      await tx.collectionItem.update({
        where: { id: item.id },
        data: { position: unique.length + index },
      })
    }

    return tx.collection.findUniqueOrThrow({ where: { id: collection.id } })
  })
}

// ---------------------------------------------------------------------------
// Sharing and reading
// ---------------------------------------------------------------------------

export interface ShareResult {
  shareToken: string
  /** Relative path; the caller builds the absolute URL from its own origin. */
  sharePath: string
}

/**
 * Issue (or reissue) a share link.
 *
 * The token is a capability: anyone holding it can read the collection while it
 * lasts, which is what "send this link to a client" means. It is stored in
 * plaintext deliberately — the owner has to be able to see and copy the link
 * again — so `revokeShareLink` exists to cut it off, and the token grants read
 * access to this one collection and nothing else.
 */
export async function shareCollection(
  actor: SessionUser,
  collectionId: string,
  options: { regenerate?: boolean } = {},
  client: DbClient = db,
): Promise<ShareResult> {
  const collection = await requireOwnCollection(actor, collectionId, client)

  const shareToken =
    collection.shareToken && !options.regenerate ? collection.shareToken : randomToken(24)
  if (shareToken !== collection.shareToken) {
    await client.collection.update({ where: { id: collection.id }, data: { shareToken } })
  }

  return { shareToken, sharePath: `/collections/${collection.id}?share=${shareToken}` }
}

export async function revokeShareLink(
  actor: SessionUser,
  collectionId: string,
  client: DbClient = db,
): Promise<void> {
  const collection = await requireOwnCollection(actor, collectionId, client)
  await client.collection.update({ where: { id: collection.id }, data: { shareToken: null } })
}

const collectionItemInclude = {
  track: {
    select: {
      id: true,
      slug: true,
      title: true,
      status: true,
      deletedAt: true,
      bpm: true,
      musicalKey: true,
      genre: true,
      mood: true,
      durationSeconds: true,
      artworkAssetId: true,
      playCount: true,
      saveCount: true,
      producer: { select: { id: true, handle: true, displayName: true } },
      licenceOptions: {
        where: { isActive: true },
        select: { priceMinor: true, currency: true },
        orderBy: { priceMinor: 'asc' },
        take: 1,
      },
    },
  },
} satisfies Prisma.CollectionItemInclude

export type CollectionItemDetail = Prisma.CollectionItemGetPayload<{
  include: typeof collectionItemInclude
}>

export interface CollectionView {
  collection: Collection
  items: CollectionItemDetail[]
  viewerIsOwner: boolean
  /** How the viewer got in — useful for showing "shared with you" in the UI. */
  accessVia: 'OWNER' | 'PUBLIC' | 'SHARE_TOKEN' | 'STAFF'
}

export interface GetCollectionInput {
  id?: string
  ownerHandle?: string
  slug?: string
  shareToken?: string
}

/**
 * Read a collection as owner, as the public, or via a share token.
 *
 * The access rule is inside the `where`: without ownership, publication or the
 * token, the row is not returned at all — so a probe for a private collection
 * cannot tell the difference between "private" and "does not exist".
 */
export async function getCollection(
  actor: SessionUser | null,
  input: GetCollectionInput,
  client: DbClient = db,
): Promise<CollectionView> {
  if (!input.id && !(input.ownerHandle && input.slug)) {
    throw badRequest('Ask for a collection by id, or by owner handle and slug.')
  }
  const isStaff = actor !== null && hasStaffRole(actor, 'MODERATOR')

  const access: Prisma.CollectionWhereInput[] = [{ isPublic: true }]
  if (actor) access.push({ ownerId: actor.id })
  if (input.shareToken) access.push({ shareToken: input.shareToken })

  const collection = await client.collection.findFirst({
    where: {
      ...(input.id ? { id: input.id } : {}),
      ...(input.ownerHandle && input.slug
        ? { slug: input.slug, owner: { handle: input.ownerHandle } }
        : {}),
      ...(isStaff ? {} : { OR: access }),
    },
  })
  if (!collection) throw notFound('Collection not found.')

  const viewerIsOwner = actor !== null && collection.ownerId === actor.id
  const accessVia: CollectionView['accessVia'] = viewerIsOwner
    ? 'OWNER'
    : collection.isPublic
      ? 'PUBLIC'
      : input.shareToken && input.shareToken === collection.shareToken
        ? 'SHARE_TOKEN'
        : 'STAFF'

  const items = await client.collectionItem.findMany({
    where: {
      collectionId: collection.id,
      // A visitor sees only tracks that are themselves visible; the owner keeps
      // seeing their own unlisted picks.
      ...(viewerIsOwner || isStaff ? {} : { track: { status: 'PUBLISHED', deletedAt: null } }),
    },
    include: collectionItemInclude,
    orderBy: [{ position: 'asc' }, { addedAt: 'asc' }],
  })

  return { collection, items, viewerIsOwner, accessVia }
}

export async function listCollections(
  actor: SessionUser,
  input: { ownerId?: string; limit?: number } = {},
  client: DbClient = db,
): Promise<Collection[]> {
  const ownerId = input.ownerId ?? actor.id
  if (ownerId !== actor.id && !hasStaffRole(actor, 'MODERATOR')) {
    // Someone else's collections are only visible through the public listing.
    return client.collection.findMany({
      where: { ownerId, isPublic: true },
      orderBy: { updatedAt: 'desc' },
      take: Math.min(input.limit ?? 50, 100),
    })
  }
  return client.collection.findMany({
    where: { ownerId },
    orderBy: { updatedAt: 'desc' },
    take: Math.min(input.limit ?? 50, 100),
  })
}

// ---------------------------------------------------------------------------
// Library
// ---------------------------------------------------------------------------

export type LibrarySection = 'saved' | 'purchased' | 'licences' | 'collections' | 'producers'

export const LIBRARY_SECTIONS: readonly LibrarySection[] = [
  'saved',
  'purchased',
  'licences',
  'collections',
  'producers',
]

export interface LibraryFilters {
  genre?: string
  mood?: string
  bpmMin?: number
  bpmMax?: number
  musicalKey?: string
}

export interface ListLibraryInput {
  sections?: LibrarySection[]
  /** Free text, matched in the database against titles, names and handles. */
  query?: string
  filters?: LibraryFilters
  limit?: number
}

export interface LibraryTrackEntry {
  trackId: string
  slug: string
  title: string
  producer: { id: string; handle: string; displayName: string }
  artworkAssetId: string | null
  bpm: number | null
  musicalKey: string | null
  genre: string | null
  addedAt: Date
}

export interface LibraryPurchase extends LibraryTrackEntry {
  orderId: string
  orderNumber: string
  licenceId: string | null
  licenceNumber: string | null
  tierName: string | null
}

export interface LibraryResult {
  savedTracks: LibraryTrackEntry[]
  purchasedTracks: LibraryPurchase[]
  licences: Licence[]
  collections: Collection[]
  savedProducers: Array<{
    producerId: string
    handle: string
    displayName: string
    note: string | null
    savedAt: Date
  }>
  counts: Record<LibrarySection, number>
}

function trackFilterWhere(input: ListLibraryInput): Prisma.TrackWhereInput {
  const filters = input.filters ?? {}
  return {
    deletedAt: null,
    ...(filters.genre ? { genre: { equals: filters.genre, mode: 'insensitive' } } : {}),
    ...(filters.mood ? { mood: { equals: filters.mood, mode: 'insensitive' } } : {}),
    ...(filters.musicalKey ? { musicalKey: { equals: filters.musicalKey, mode: 'insensitive' } } : {}),
    ...(filters.bpmMin !== undefined || filters.bpmMax !== undefined
      ? {
          bpm: {
            ...(filters.bpmMin !== undefined ? { gte: filters.bpmMin } : {}),
            ...(filters.bpmMax !== undefined ? { lte: filters.bpmMax } : {}),
          },
        }
      : {}),
    ...(input.query
      ? {
          OR: [
            { title: { contains: input.query, mode: 'insensitive' as const } },
            { producer: { displayName: { contains: input.query, mode: 'insensitive' as const } } },
            { producer: { handle: { contains: input.query, mode: 'insensitive' as const } } },
          ],
        }
      : {}),
  }
}

/**
 * Everything the user owns or kept: saves, purchases, licences, collections and
 * saved producers.
 *
 * Filtering and search run in the database on each section, so a filtered
 * library is a filtered query rather than a page of results narrowed after the
 * fact — the counts and the rows always describe the same set.
 */
export async function listLibrary(
  actor: SessionUser,
  input: ListLibraryInput = {},
  client: DbClient = db,
): Promise<LibraryResult> {
  const sections = input.sections?.length ? input.sections : [...LIBRARY_SECTIONS]
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 100)
  const query = input.query?.trim().slice(0, 80) || undefined
  const trackWhere = trackFilterWhere({ ...input, query })

  const result: LibraryResult = {
    savedTracks: [],
    purchasedTracks: [],
    licences: [],
    collections: [],
    savedProducers: [],
    counts: { saved: 0, purchased: 0, licences: 0, collections: 0, producers: 0 },
  }

  if (sections.includes('saved')) {
    const [rows, count] = await Promise.all([
      client.savedTrack.findMany({
        where: { userId: actor.id, track: trackWhere },
        include: {
          track: {
            select: {
              id: true,
              slug: true,
              title: true,
              artworkAssetId: true,
              bpm: true,
              musicalKey: true,
              genre: true,
              producer: { select: { id: true, handle: true, displayName: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
      client.savedTrack.count({ where: { userId: actor.id, track: trackWhere } }),
    ])
    result.savedTracks = rows.map((row) => ({
      trackId: row.track.id,
      slug: row.track.slug,
      title: row.track.title,
      producer: row.track.producer,
      artworkAssetId: row.track.artworkAssetId,
      bpm: row.track.bpm,
      musicalKey: row.track.musicalKey,
      genre: row.track.genre,
      addedAt: row.createdAt,
    }))
    result.counts.saved = count
  }

  if (sections.includes('purchased')) {
    // A purchase is an order item on an order that was actually paid — never a
    // basket, never an abandoned checkout.
    const where: Prisma.OrderItemWhereInput = {
      kind: 'TRACK_LICENCE',
      order: {
        buyerId: actor.id,
        status: { in: ['PAID', 'PROCESSING', 'DELIVERED', 'COMPLETED', 'DISPUTED'] },
      },
      track: trackWhere,
    }
    const [rows, count] = await Promise.all([
      client.orderItem.findMany({
        where,
        include: {
          order: { select: { id: true, number: true } },
          option: { select: { name: true } },
          licence: { select: { id: true, number: true } },
          track: {
            select: {
              id: true,
              slug: true,
              title: true,
              artworkAssetId: true,
              bpm: true,
              musicalKey: true,
              genre: true,
              producer: { select: { id: true, handle: true, displayName: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
      client.orderItem.count({ where }),
    ])
    result.purchasedTracks = rows
      .filter((row) => row.track !== null)
      .map((row) => ({
        trackId: row.track!.id,
        slug: row.track!.slug,
        title: row.track!.title,
        producer: row.track!.producer,
        artworkAssetId: row.track!.artworkAssetId,
        bpm: row.track!.bpm,
        musicalKey: row.track!.musicalKey,
        genre: row.track!.genre,
        addedAt: row.createdAt,
        orderId: row.order.id,
        orderNumber: row.order.number,
        licenceId: row.licence?.id ?? null,
        licenceNumber: row.licence?.number ?? null,
        tierName: row.option?.name ?? null,
      }))
    result.counts.purchased = count
  }

  if (sections.includes('licences')) {
    const where: Prisma.LicenceWhereInput = {
      holderId: actor.id,
      ...(query ? { track: { title: { contains: query, mode: 'insensitive' } } } : {}),
    }
    const [rows, count] = await Promise.all([
      client.licence.findMany({ where, orderBy: { issuedAt: 'desc' }, take: limit }),
      client.licence.count({ where }),
    ])
    result.licences = rows
    result.counts.licences = count
  }

  if (sections.includes('collections')) {
    const where: Prisma.CollectionWhereInput = {
      ownerId: actor.id,
      ...(query ? { name: { contains: query, mode: 'insensitive' } } : {}),
    }
    const [rows, count] = await Promise.all([
      client.collection.findMany({ where, orderBy: { updatedAt: 'desc' }, take: limit }),
      client.collection.count({ where }),
    ])
    result.collections = rows
    result.counts.collections = count
  }

  if (sections.includes('producers')) {
    const where: Prisma.SavedProducerWhereInput = {
      userId: actor.id,
      ...(query
        ? {
            producer: {
              OR: [
                { displayName: { contains: query, mode: 'insensitive' } },
                { handle: { contains: query, mode: 'insensitive' } },
              ],
            },
          }
        : {}),
    }
    const [rows, count] = await Promise.all([
      client.savedProducer.findMany({
        where,
        include: { producer: { select: { id: true, handle: true, displayName: true } } },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
      client.savedProducer.count({ where }),
    ])
    result.savedProducers = rows.map((row) => ({
      producerId: row.producer.id,
      handle: row.producer.handle,
      displayName: row.producer.displayName,
      note: row.note,
      savedAt: row.createdAt,
    }))
    result.counts.producers = count
  }

  return result
}
