import 'server-only'
import type { Comment, Post, PostKind, PostVisibility, Prisma, ReactionTarget } from '@/generated/prisma'
import { isStaff, type SessionUser } from '@/lib/auth'
import { db, type DbClient } from '@/lib/db'
import { badRequest, forbidden, notFound, validationFailed } from '@/lib/errors'
import { enforceRateLimit } from '@/lib/rate-limit'
import { parseRichText } from '@/lib/rich-text'
import { notify } from './notification-service'
import { withTransaction } from './auth-service'
import { notificationLink } from '@/lib/notification-links'
import { sanitiseRoleKeys } from '@/lib/music-roles'

/**
 * Posts, comments, reactions and the two feeds.
 *
 * The following feed is chronological. That is a product requirement, not an
 * unfinished ranking: people who follow someone are asking to see what that
 * person posted, in the order they posted it, and an engagement-optimised
 * reordering answers a different question than the one the user asked.
 *
 * The discover feed does rank, but only on signals a person can be told about —
 * genres they listed, people they follow, where they are, how recent a post is.
 * Every item carries the reasons it was chosen, and a candidate with no reason
 * is dropped rather than shown with a vague label.
 *
 * Visibility is enforced by `postVisibilityWhere` inside the query. Fetching
 * rows and filtering them in JavaScript would mean every count, cursor and
 * aggregate was computed over posts the viewer is not allowed to see.
 */

const DEFAULT_PAGE_SIZE = 20
const MAX_PAGE_SIZE = 50
const MAX_BODY_LENGTH = 5_000
const MAX_COMMENT_LENGTH = 2_000
const MAX_MEDIA_PER_POST = 4

export interface PageInput {
  cursor?: string
  limit?: number
}

export interface CursorPage<T> {
  items: T[]
  nextCursor: string | null
}

function pageSize(limit: number | undefined): number {
  return Math.min(Math.max(limit ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE)
}

// ---------------------------------------------------------------------------
// Visibility
// ---------------------------------------------------------------------------

const AUTHOR_IS_REACHABLE = {
  deletedAt: null,
  status: { notIn: ['SUSPENDED', 'DEACTIVATED'] as const },
} satisfies Prisma.UserWhereInput

/**
 * The predicate that decides which posts a viewer may see.
 *
 * PUBLIC is everyone. FOLLOWERS requires a `Follow` row from the viewer to the
 * author. CONNECTIONS requires an accepted `Connection` in either direction.
 * The author always sees their own. A block in either direction removes the
 * author's posts entirely.
 */
export function postVisibilityWhere(viewerId: string | null): Prisma.PostWhereInput {
  if (!viewerId) {
    return {
      deletedAt: null,
      isHidden: false,
      visibility: 'PUBLIC',
      author: {
        ...AUTHOR_IS_REACHABLE,
        // Nobody is connected to a signed-out visitor, so a private account's
        // posts are simply out of reach.
        OR: [{ profile: { is: { isPrivate: false } } }, { profile: { is: null } }],
      },
    }
  }

  return {
    deletedAt: null,
    isHidden: false,
    author: {
      ...AUTHOR_IS_REACHABLE,
      blocksMade: { none: { blockedId: viewerId } },
      blocksReceived: { none: { blockerId: viewerId } },
    },
    OR: [
      { authorId: viewerId },
      {
        visibility: 'PUBLIC',
        // A public post by a private account is still only for people that
        // account accepted. Instagram's rule, and the reason the flag is worth
        // having: switching to private has to cover what you already posted,
        // not just what you post next.
        author: {
          OR: [
            { profile: { is: { isPrivate: false } } },
            { profile: { is: null } },
            { connectionsSent: { some: { addresseeId: viewerId, status: 'ACCEPTED' } } },
            { connectionsReceived: { some: { requesterId: viewerId, status: 'ACCEPTED' } } },
          ],
        },
      },
      { visibility: 'FOLLOWERS', author: { followers: { some: { followerId: viewerId } } } },
      {
        visibility: 'CONNECTIONS',
        author: {
          OR: [
            { connectionsSent: { some: { addresseeId: viewerId, status: 'ACCEPTED' } } },
            { connectionsReceived: { some: { requesterId: viewerId, status: 'ACCEPTED' } } },
          ],
        },
      },
    ],
  }
}

const postSelect = {
  id: true,
  authorId: true,
  kind: true,
  seekingRoles: true,
  visibility: true,
  body: true,
  trackId: true,
  genres: true,
  tags: true,
  likeCount: true,
  commentCount: true,
  saveCount: true,
  shareCount: true,
  createdAt: true,
  author: {
    select: {
      id: true,
      handle: true,
      handleDisplay: true,
      displayName: true,
      profile: { select: { avatarAssetId: true, city: true, country: true } },
    },
  },
  media: { select: { assetId: true, position: true }, orderBy: { position: 'asc' as const } },
  track: { select: { id: true, slug: true, title: true, artworkAssetId: true, durationSeconds: true } },
} satisfies Prisma.PostSelect

export type FeedPost = Prisma.PostGetPayload<{ select: typeof postSelect }>

// ---------------------------------------------------------------------------
// Writing posts
// ---------------------------------------------------------------------------

export interface CreatePostInput {
  kind?: PostKind
  visibility?: PostVisibility
  body?: string | null
  trackId?: string | null
  genres?: string[]
  tags?: string[]
  mediaAssetIds?: string[]
  /**
   * Which roles the post is about — who is wanted, or what is being offered.
   * Only meaningful for COLLAB_REQUEST and AVAILABILITY; ignored elsewhere, so
   * a stray value on a text post cannot make it appear in role searches.
   */
  seekingRoles?: string[]
}

/** Kinds that are about a track, and therefore require one. */
const TRACK_KINDS: readonly PostKind[] = ['NEW_TRACK', 'RELEASE']

function cleanTerms(values: string[] | undefined, field: string, max = 10): string[] {
  if (!values) return []
  const cleaned = [
    ...new Set(values.map((value) => value.trim().toLowerCase()).filter((value) => value.length > 0)),
  ].map((value) => value.slice(0, 40))
  if (cleaned.length > max) throw validationFailed({ [field]: [`Use at most ${max} entries.`] })
  return cleaned
}

export async function createPost(
  actor: SessionUser,
  input: CreatePostInput,
  client: DbClient = db,
): Promise<FeedPost> {
  await enforceRateLimit('post:create', actor.id)

  if (actor.status === 'RESTRICTED') {
    throw forbidden('Your account is currently restricted from posting.')
  }

  const kind: PostKind = input.kind ?? 'TEXT'

  // Sanitised against the taxonomy and confined to the two kinds it means
  // something for. Storing arbitrary strings here would put them into a field
  // that is rendered on the feed and matched against profiles.
  const seekingRoles =
    kind === 'COLLAB_REQUEST' || kind === 'AVAILABILITY'
      ? sanitiseRoleKeys(input.seekingRoles).slice(0, 6)
      : []
  const visibility: PostVisibility = input.visibility ?? 'PUBLIC'
  const body = input.body?.trim() ?? null
  const mediaAssetIds = [...new Set(input.mediaAssetIds ?? [])]

  if (body && body.length > MAX_BODY_LENGTH) {
    throw validationFailed({ body: [`Use at most ${MAX_BODY_LENGTH} characters.`] })
  }
  if (mediaAssetIds.length > MAX_MEDIA_PER_POST) {
    throw validationFailed({ media: [`Attach at most ${MAX_MEDIA_PER_POST} images.`] })
  }

  let trackId: string | null = null
  if (input.trackId) {
    const track = await client.track.findFirst({
      where: { id: input.trackId, producerId: actor.id, deletedAt: null },
      select: { id: true },
    })
    if (!track) throw notFound('That track is not available to post about.')
    trackId = track.id
  }
  if (TRACK_KINDS.includes(kind) && !trackId) {
    throw validationFailed({ trackId: ['Choose one of your tracks for this kind of post.'] })
  }
  if (!body && !trackId && mediaAssetIds.length === 0) {
    throw badRequest('A post needs text, a track, or an image.')
  }

  if (mediaAssetIds.length > 0) {
    const owned = await client.asset.findMany({
      where: { id: { in: mediaAssetIds }, ownerId: actor.id, purpose: 'POST_IMAGE', status: 'READY' },
      select: { id: true },
    })
    if (owned.length !== mediaAssetIds.length) throw notFound('One of those images is not available.')
  }

  // Hashtags and mentions are parsed once, here, and stored as rows. Re-parsing
  // at render time would mean a handle change silently breaking an existing
  // mention, and would make notifying a second parse that could disagree with
  // the first.
  const { hashtags, handles, labels } = parseRichText(body)

  const mentioned = handles.length > 0
    ? await client.user.findMany({
        where: { handle: { in: handles }, deletedAt: null, status: 'ACTIVE' },
        select: { id: true, handle: true, displayName: true },
      })
    : []

  const post = await client.post.create({
    data: {
      authorId: actor.id,
      kind,
      seekingRoles,
      visibility,
      body,
      trackId,
      genres: cleanTerms(input.genres, 'genres'),
      tags: cleanTerms(input.tags, 'tags'),
      ...(mediaAssetIds.length > 0
        ? { media: { create: mediaAssetIds.map((assetId, position) => ({ assetId, position })) } }
        : {}),
      ...(mentioned.length > 0
        ? { mentions: { create: mentioned.map((user) => ({ userId: user.id })) } }
        : {}),
    },
    select: postSelect,
  })

  // Hashtag rows are upserted and counted in the same pass. The unique index on
  // `tag` is what makes two people posting the same tag at once safe.
  for (const tag of hashtags) {
    const hashtag = await client.hashtag.upsert({
      where: { tag },
      update: { postCount: { increment: 1 } },
      create: { tag, label: labels[tag] ?? tag, postCount: 1 },
      select: { id: true },
    })
    await client.postHashtag.createMany({
      data: [{ postId: post.id, hashtagId: hashtag.id }],
      skipDuplicates: true,
    })
  }

  // Mentioning yourself is not a notification worth sending.
  for (const user of mentioned.filter((candidate) => candidate.id !== actor.id)) {
    await notify(
      user.id,
      {
        group: 'SOCIAL',
        type: 'post.mentioned',
        title: `${actor.displayName} mentioned you`,
        body: body?.slice(0, 140) ?? undefined,
        linkUrl: notificationLink.post(post.id),
        actorId: actor.id,
      },
      client,
      // A failed notification must not roll back a published post.
    ).catch(() => undefined)
  }

  return post
}

/**
 * Soft-delete a post. The row survives because comments, reports and moderation
 * actions reference it, and a deleted post that vanished from the record would
 * take the evidence of why it was deleted with it.
 */
export async function deletePost(
  actor: SessionUser,
  postId: string,
  client: DbClient = db,
): Promise<void> {
  const result = await client.post.updateMany({
    where: {
      id: postId,
      deletedAt: null,
      // Staff may delete any post; everyone else only their own. The authority
      // is in the predicate, so an unauthorised delete matches nothing.
      ...(isStaff(actor) ? {} : { authorId: actor.id }),
    },
    data: { deletedAt: new Date() },
  })
  if (result.count === 0) throw notFound('That post no longer exists.')
}

// ---------------------------------------------------------------------------
// Reading feeds
// ---------------------------------------------------------------------------

export async function getPost(
  actor: SessionUser | null,
  postId: string,
  client: DbClient = db,
): Promise<FeedPost> {
  const post = await client.post.findFirst({
    where: { id: postId, ...postVisibilityWhere(actor?.id ?? null) },
    select: postSelect,
  })
  if (!post) throw notFound('That post is not available.')
  return post
}

/**
 * Posts from the people the viewer follows, plus their own, newest first.
 *
 * Strictly chronological — see the note at the top of this file.
 */
export async function followingFeed(
  actor: SessionUser,
  input: PageInput = {},
  client: DbClient = db,
): Promise<CursorPage<FeedPost>> {
  const limit = pageSize(input.limit)

  const rows = await client.post.findMany({
    // The two conditions are ANDed as separate objects rather than merged:
    // both contain an `OR`, and spreading one over the other would silently
    // drop the visibility rules.
    where: {
      AND: [
        postVisibilityWhere(actor.id),
        { OR: [{ authorId: actor.id }, { author: { followers: { some: { followerId: actor.id } } } }] },
      ],
    },
    select: postSelect,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  })

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  return { items: page, nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null }
}

export type DiscoverReasonCode = 'SHARED_GENRE' | 'FOLLOWED_AUTHOR' | 'SAME_CITY' | 'RECENT'

export interface DiscoverReason {
  code: DiscoverReasonCode
  /** Shown to the viewer verbatim. Anything unexplainable is not shown at all. */
  text: string
}

export interface DiscoverItem {
  post: FeedPost
  score: number
  reasons: DiscoverReason[]
}

const DISCOVER_WEIGHTS: Record<DiscoverReasonCode, number> = {
  FOLLOWED_AUTHOR: 4,
  SHARED_GENRE: 3,
  SAME_CITY: 2,
  RECENT: 1,
}

/** Posts older than this stop being "discover" material at all. */
const DISCOVER_WINDOW_DAYS = 30

/**
 * A small, explainable discover feed.
 *
 * Every candidate query already carries the visibility predicate, so nothing
 * private can enter the pool and be ranked out of it later.
 */
export async function discoverFeed(
  actor: SessionUser | null,
  input: { limit?: number } = {},
  client: DbClient = db,
  now: Date = new Date(),
): Promise<DiscoverItem[]> {
  const limit = pageSize(input.limit)
  const since = new Date(now.getTime() - DISCOVER_WINDOW_DAYS * 24 * 60 * 60 * 1000)
  const visible = postVisibilityWhere(actor?.id ?? null)

  /**
   * Compose a candidate query. The visibility predicate is kept as its own
   * conjunct because it constrains `author` and `OR`, which the extra
   * conditions also use — merging the two objects would overwrite it.
   */
  const withVisibility = (extra: Prisma.PostWhereInput): Prisma.PostWhereInput => ({
    AND: [visible, { createdAt: { gte: since } }, extra],
  })

  if (!actor) {
    const recent = await client.post.findMany({
      where: withVisibility({}),
      select: postSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
    })
    return recent.map((post) => ({
      post,
      score: DISCOVER_WEIGHTS.RECENT,
      reasons: [{ code: 'RECENT', text: 'Recently posted on Roro' }],
    }))
  }

  const profile = await client.profile.findUnique({
    where: { userId: actor.id },
    select: { genres: true, city: true },
  })
  const genres = (profile?.genres ?? []).slice(0, 5).map((genre) => genre.toLowerCase())

  const notMine: Prisma.PostWhereInput = { authorId: { not: actor.id } }

  const [byGenre, byFollowed, byCity, recent] = await Promise.all([
    genres.length > 0
      ? client.post.findMany({
          where: withVisibility({ ...notMine, genres: { hasSome: genres } }),
          select: postSelect,
          orderBy: [{ createdAt: 'desc' }],
          take: limit * 2,
        })
      : Promise.resolve([]),
    client.post.findMany({
      where: withVisibility({
        ...notMine,
        author: { followers: { some: { followerId: actor.id } } },
      }),
      select: postSelect,
      orderBy: [{ createdAt: 'desc' }],
      take: limit * 2,
    }),
    profile?.city
      ? client.post.findMany({
          where: withVisibility({
            ...notMine,
            author: { profile: { city: { equals: profile.city, mode: 'insensitive' } } },
          }),
          select: postSelect,
          orderBy: [{ createdAt: 'desc' }],
          take: limit * 2,
        })
      : Promise.resolve([]),
    client.post.findMany({
      where: withVisibility(notMine),
      select: postSelect,
      orderBy: [{ createdAt: 'desc' }],
      take: limit,
    }),
  ])

  const candidates = new Map<string, FeedPost>()
  const reasons = new Map<string, Map<DiscoverReasonCode, DiscoverReason>>()

  const addReason = (post: FeedPost, reason: DiscoverReason) => {
    candidates.set(post.id, post)
    const forPost = reasons.get(post.id) ?? new Map<DiscoverReasonCode, DiscoverReason>()
    if (!forPost.has(reason.code)) forPost.set(reason.code, reason)
    reasons.set(post.id, forPost)
  }

  for (const post of byGenre) {
    const shared = post.genres.find((genre) => genres.includes(genre.toLowerCase()))
    if (shared) addReason(post, { code: 'SHARED_GENRE', text: `${shared} is in your profile` })
  }
  for (const post of byFollowed) {
    addReason(post, { code: 'FOLLOWED_AUTHOR', text: `Because you follow ${post.author.displayName}` })
  }
  for (const post of byCity) {
    if (profile?.city) addReason(post, { code: 'SAME_CITY', text: `Posted by someone in ${profile.city}` })
  }
  // Recency only fills the tail, so a new account still sees something and is
  // still told why it is there.
  if (candidates.size < limit) {
    for (const post of recent) {
      if (candidates.has(post.id)) continue
      addReason(post, { code: 'RECENT', text: 'Recently posted on Roro' })
    }
  }

  return [...candidates.values()]
    .map((post) => {
      const postReasons = [...(reasons.get(post.id)?.values() ?? [])]
      const score = postReasons.reduce((total, reason) => total + DISCOVER_WEIGHTS[reason.code], 0)
      return { post, score, reasons: postReasons }
    })
    .filter((item) => item.reasons.length > 0)
    .sort((a, b) => b.score - a.score || b.post.createdAt.getTime() - a.post.createdAt.getTime())
    .slice(0, limit)
}

// ---------------------------------------------------------------------------
// Comments
// ---------------------------------------------------------------------------

export interface AddCommentInput {
  postId?: string
  trackId?: string
  parentId?: string
  body: string
}

const commentSelect = {
  id: true,
  authorId: true,
  postId: true,
  trackId: true,
  parentId: true,
  body: true,
  likeCount: true,
  replyCount: true,
  createdAt: true,
  author: {
    select: {
      id: true,
      handle: true,
      displayName: true,
      profile: { select: { avatarAssetId: true } },
    },
  },
} satisfies Prisma.CommentSelect

export type FeedComment = Prisma.CommentGetPayload<{ select: typeof commentSelect }>

export async function addComment(
  actor: SessionUser,
  input: AddCommentInput,
  client: DbClient = db,
): Promise<FeedComment> {
  await enforceRateLimit('comment:create', actor.id)

  if (actor.status === 'RESTRICTED') {
    throw forbidden('Your account is currently restricted from commenting.')
  }

  const body = input.body.trim()
  if (body.length === 0) throw validationFailed({ body: ['Write something first.'] })
  if (body.length > MAX_COMMENT_LENGTH) {
    throw validationFailed({ body: [`Use at most ${MAX_COMMENT_LENGTH} characters.`] })
  }
  if ((input.postId ? 1 : 0) + (input.trackId ? 1 : 0) !== 1) {
    throw badRequest('A comment belongs to exactly one post or track.')
  }

  let notifyUserId: string | null = null
  let commentTargetSlug: string | null = null

  if (input.postId) {
    // The visibility predicate is the authorization: a post the actor cannot
    // read is a post they cannot comment on, and it is reported as missing.
    const post = await client.post.findFirst({
      where: { id: input.postId, ...postVisibilityWhere(actor.id) },
      select: { id: true, authorId: true },
    })
    if (!post) throw notFound('That post is not available.')
    notifyUserId = post.authorId
  } else if (input.trackId) {
    const track = await client.track.findFirst({
      where: { id: input.trackId, deletedAt: null, status: { in: ['PUBLISHED', 'UNLISTED'] } },
      // The slug is selected for the notification link: /beats/[slug] is the
      // only public track route, and an id there resolves to not-found.
      select: { id: true, slug: true, producerId: true, allowComments: true },
    })
    if (!track) throw notFound('That track is not available.')
    if (!track.allowComments) throw forbidden('Comments are turned off for this track.')
    notifyUserId = track.producerId
    commentTargetSlug = track.slug
  }

  if (input.parentId) {
    const parent = await client.comment.findFirst({
      where: {
        id: input.parentId,
        deletedAt: null,
        isHidden: false,
        ...(input.postId ? { postId: input.postId } : { trackId: input.trackId }),
      },
      select: { id: true, authorId: true },
    })
    if (!parent) throw notFound('That comment no longer exists.')
    notifyUserId = parent.authorId
  }

  const comment = await withTransaction(client, async (tx) => {
    const created = await tx.comment.create({
      data: {
        authorId: actor.id,
        postId: input.postId ?? null,
        trackId: input.trackId ?? null,
        parentId: input.parentId ?? null,
        body,
      },
      select: commentSelect,
    })
    if (input.postId) {
      await tx.post.update({ where: { id: input.postId }, data: { commentCount: { increment: 1 } } })
    }
    if (input.parentId) {
      await tx.comment.update({ where: { id: input.parentId }, data: { replyCount: { increment: 1 } } })
    }
    return created
  })

  if (notifyUserId && notifyUserId !== actor.id) {
    await notify(notifyUserId, {
      group: 'SOCIAL',
      type: input.parentId ? 'social.comment.replied' : 'social.comment.created',
      title: `${actor.displayName} ${input.parentId ? 'replied to your comment' : 'commented'}`,
      body: body.slice(0, 200),
      linkUrl: input.postId
        ? notificationLink.post(input.postId)
        : commentTargetSlug
          ? notificationLink.track(commentTargetSlug)
          : undefined,
      actorId: actor.id,
    })
  }

  return comment
}

export async function deleteComment(
  actor: SessionUser,
  commentId: string,
  client: DbClient = db,
): Promise<void> {
  const comment = await client.comment.findFirst({
    where: {
      id: commentId,
      deletedAt: null,
      ...(isStaff(actor) ? {} : { authorId: actor.id }),
    },
    select: { id: true, postId: true, parentId: true },
  })
  if (!comment) throw notFound('That comment no longer exists.')

  await withTransaction(client, async (tx) => {
    await tx.comment.update({ where: { id: comment.id }, data: { deletedAt: new Date() } })
    if (comment.postId) {
      await tx.post.update({ where: { id: comment.postId }, data: { commentCount: { decrement: 1 } } })
    }
    if (comment.parentId) {
      await tx.comment.update({ where: { id: comment.parentId }, data: { replyCount: { decrement: 1 } } })
    }
  })
}

export async function listComments(
  actor: SessionUser | null,
  target: { postId?: string; trackId?: string },
  input: PageInput = {},
  client: DbClient = db,
): Promise<CursorPage<FeedComment>> {
  const limit = pageSize(input.limit)

  if ((target.postId ? 1 : 0) + (target.trackId ? 1 : 0) !== 1) {
    throw badRequest('Read comments for exactly one post or track.')
  }
  if (target.postId) {
    const post = await client.post.findFirst({
      where: { id: target.postId, ...postVisibilityWhere(actor?.id ?? null) },
      select: { id: true },
    })
    if (!post) throw notFound('That post is not available.')
  }

  const rows = await client.comment.findMany({
    where: {
      deletedAt: null,
      isHidden: false,
      ...(target.postId ? { postId: target.postId } : { trackId: target.trackId }),
    },
    select: commentSelect,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  })

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  return { items: page, nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null }
}

// ---------------------------------------------------------------------------
// Reactions
// ---------------------------------------------------------------------------

export interface ToggleReactionResult {
  reacted: boolean
  likeCount: number
}

/**
 * Add or remove the viewer's reaction.
 *
 * The unique index on (user, target) is what makes this safe under a double
 * click: the counter only moves when a row was actually written or removed, in
 * the same transaction as the row itself.
 */
export async function toggleReaction(
  actor: SessionUser,
  target: ReactionTarget,
  targetId: string,
  client: DbClient = db,
): Promise<ToggleReactionResult> {
  await enforceRateLimit('reaction:toggle', actor.id)

  if (target === 'POST') {
    const post = await client.post.findFirst({
      where: { id: targetId, ...postVisibilityWhere(actor.id) },
      select: { id: true, authorId: true },
    })
    if (!post) throw notFound('That post is not available.')

    const result = await withTransaction(client, async (tx) => {
      const existing = await tx.reaction.findUnique({
        where: { userId_postId: { userId: actor.id, postId: post.id } },
        select: { id: true },
      })
      if (existing) {
        await tx.reaction.delete({ where: { id: existing.id } })
        const updated = await tx.post.update({
          where: { id: post.id },
          data: { likeCount: { decrement: 1 } },
          select: { likeCount: true },
        })
        return { reacted: false, likeCount: updated.likeCount }
      }
      await tx.reaction.create({ data: { userId: actor.id, target: 'POST', postId: post.id } })
      const updated = await tx.post.update({
        where: { id: post.id },
        data: { likeCount: { increment: 1 } },
        select: { likeCount: true },
      })
      return { reacted: true, likeCount: updated.likeCount }
    })

    if (result.reacted && post.authorId !== actor.id) {
      await notify(post.authorId, {
        group: 'SOCIAL',
        type: 'social.post.reaction',
        title: `${actor.displayName} liked your post`,
        linkUrl: notificationLink.post(post.id),
        actorId: actor.id,
      })
    }
    return result
  }

  if (target === 'COMMENT') {
    const comment = await client.comment.findFirst({
      where: {
        id: targetId,
        deletedAt: null,
        isHidden: false,
        // A comment inherits the visibility of whatever it hangs off.
        OR: [{ post: postVisibilityWhere(actor.id) }, { track: { deletedAt: null, status: 'PUBLISHED' } }],
      },
      select: { id: true },
    })
    if (!comment) throw notFound('That comment is not available.')

    return withTransaction(client, async (tx) => {
      const existing = await tx.reaction.findUnique({
        where: { userId_commentId: { userId: actor.id, commentId: comment.id } },
        select: { id: true },
      })
      if (existing) {
        await tx.reaction.delete({ where: { id: existing.id } })
        const updated = await tx.comment.update({
          where: { id: comment.id },
          data: { likeCount: { decrement: 1 } },
          select: { likeCount: true },
        })
        return { reacted: false, likeCount: updated.likeCount }
      }
      await tx.reaction.create({ data: { userId: actor.id, target: 'COMMENT', commentId: comment.id } })
      const updated = await tx.comment.update({
        where: { id: comment.id },
        data: { likeCount: { increment: 1 } },
        select: { likeCount: true },
      })
      return { reacted: true, likeCount: updated.likeCount }
    })
  }

  const track = await client.track.findFirst({
    where: { id: targetId, deletedAt: null, status: { in: ['PUBLISHED', 'UNLISTED'] } },
    select: { id: true },
  })
  if (!track) throw notFound('That track is not available.')

  return withTransaction(client, async (tx) => {
    const existing = await tx.reaction.findUnique({
      where: { userId_trackId: { userId: actor.id, trackId: track.id } },
      select: { id: true },
    })
    if (existing) {
      await tx.reaction.delete({ where: { id: existing.id } })
      const updated = await tx.track.update({
        where: { id: track.id },
        data: { likeCount: { decrement: 1 } },
        select: { likeCount: true },
      })
      return { reacted: false, likeCount: updated.likeCount }
    }
    await tx.reaction.create({ data: { userId: actor.id, target: 'TRACK', trackId: track.id } })
    const updated = await tx.track.update({
      where: { id: track.id },
      data: { likeCount: { increment: 1 } },
      select: { likeCount: true },
    })
    return { reacted: true, likeCount: updated.likeCount }
  })
}

// ---------------------------------------------------------------------------
// Saved posts
// ---------------------------------------------------------------------------

export interface SavePostResult {
  saved: boolean
  saveCount: number
}

export async function savePost(
  actor: SessionUser,
  postId: string,
  client: DbClient = db,
): Promise<SavePostResult> {
  const post = await client.post.findFirst({
    where: { id: postId, ...postVisibilityWhere(actor.id) },
    select: { id: true },
  })
  if (!post) throw notFound('That post is not available.')

  return withTransaction(client, async (tx) => {
    const created = await tx.postSave.createMany({
      data: [{ userId: actor.id, postId: post.id }],
      skipDuplicates: true,
    })
    if (created.count === 0) {
      const current = await tx.post.findUnique({ where: { id: post.id }, select: { saveCount: true } })
      return { saved: true, saveCount: current?.saveCount ?? 0 }
    }
    const updated = await tx.post.update({
      where: { id: post.id },
      data: { saveCount: { increment: 1 } },
      select: { saveCount: true },
    })
    return { saved: true, saveCount: updated.saveCount }
  })
}

export async function unsavePost(
  actor: SessionUser,
  postId: string,
  client: DbClient = db,
): Promise<SavePostResult> {
  return withTransaction(client, async (tx) => {
    const removed = await tx.postSave.deleteMany({ where: { userId: actor.id, postId } })
    if (removed.count === 0) {
      const current = await tx.post.findUnique({ where: { id: postId }, select: { saveCount: true } })
      return { saved: false, saveCount: current?.saveCount ?? 0 }
    }
    const updated = await tx.post.update({
      where: { id: postId },
      data: { saveCount: { decrement: 1 } },
      select: { saveCount: true },
    })
    return { saved: false, saveCount: updated.saveCount }
  })
}

export async function listSavedPosts(
  actor: SessionUser,
  input: PageInput = {},
  client: DbClient = db,
): Promise<CursorPage<FeedPost>> {
  const limit = pageSize(input.limit)
  const rows = await client.postSave.findMany({
    // Saving a post does not grant permanent access to it: the visibility
    // predicate is re-applied on every read.
    where: { userId: actor.id, post: postVisibilityWhere(actor.id) },
    select: { id: true, post: { select: postSelect } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  })

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  return {
    items: page.map((row) => row.post),
    nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null,
  }
}

export type { Post, Comment }

// ---------------------------------------------------------------------------
// Media discovery
// ---------------------------------------------------------------------------

export interface DiscoverMediaItem {
  postId: string
  assetId: string
  authorHandle: string
  authorName: string
  /** Alt text: the post body, trimmed. Empty when the post is media-only. */
  caption: string
  mediaCount: number
  createdAt: Date
}

/**
 * Public posts that carry an image, newest first — the grid behind Explore.
 *
 * Reuses `postVisibilityWhere` rather than filtering on `visibility: 'PUBLIC'`
 * directly. That predicate is the one place that knows what a given viewer may
 * see, including FOLLOWERS and CONNECTIONS posts they are entitled to; writing
 * a second, simpler rule here is how a grid ends up showing a private post to
 * a stranger the first time the visibility model gains a case.
 *
 * Only the first image of each post is returned. A grid cell shows one tile,
 * and fetching every asset of every post to display one of them is wasted work
 * on a database this size.
 */
export async function discoverMedia(
  actor: SessionUser | null,
  input: { limit?: number } = {},
  client: DbClient = db,
): Promise<DiscoverMediaItem[]> {
  const limit = Math.min(Math.max(input.limit ?? 36, 1), 90)

  const posts = await client.post.findMany({
    where: {
      AND: [
        postVisibilityWhere(actor?.id ?? null),
        // `some: {}` rather than a count: this is an EXISTS, so the database
        // stops at the first match instead of counting every row.
        { media: { some: {} } },
        { author: { deletedAt: null } },
      ],
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: {
      id: true,
      body: true,
      createdAt: true,
      author: { select: { handleDisplay: true, displayName: true } },
      media: {
        orderBy: { position: 'asc' },
        take: 1,
        select: { assetId: true },
      },
      _count: { select: { media: true } },
    },
  })

  return posts
    .filter((post) => post.media.length > 0)
    .map((post) => ({
      postId: post.id,
      assetId: post.media[0].assetId,
      authorHandle: post.author.handleDisplay,
      authorName: post.author.displayName,
      caption: (post.body ?? '').trim().slice(0, 120),
      mediaCount: post._count.media,
      createdAt: post.createdAt,
    }))
}

/**
 * One person's posts that carry an image — the grid on their profile.
 *
 * Same visibility predicate as everywhere else, which is what makes the private
 * account flag work here for free: a private profile's grid is empty to a
 * stranger and full to an accepted connection, without this function knowing
 * the rule. Adding an `authorId` filter to a query that already decides who may
 * see what is the whole implementation.
 */
export async function userMedia(
  actor: SessionUser | null,
  authorId: string,
  input: { limit?: number } = {},
  client: DbClient = db,
): Promise<DiscoverMediaItem[]> {
  const limit = Math.min(Math.max(input.limit ?? 36, 1), 90)

  const posts = await client.post.findMany({
    where: {
      AND: [postVisibilityWhere(actor?.id ?? null), { authorId }, { media: { some: {} } }],
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: {
      id: true,
      body: true,
      createdAt: true,
      author: { select: { handleDisplay: true, displayName: true } },
      media: { orderBy: { position: 'asc' }, take: 1, select: { assetId: true } },
      _count: { select: { media: true } },
    },
  })

  return posts
    .filter((post) => post.media.length > 0)
    .map((post) => ({
      postId: post.id,
      assetId: post.media[0].assetId,
      authorHandle: post.author.handleDisplay,
      authorName: post.author.displayName,
      caption: (post.body ?? '').trim().slice(0, 120),
      mediaCount: post._count.media,
      createdAt: post.createdAt,
    }))
}
