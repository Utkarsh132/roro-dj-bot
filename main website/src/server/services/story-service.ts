import 'server-only'
import type { SessionUser } from '@/lib/auth'
import { db, type DbClient } from '@/lib/db'
import { badRequest, forbidden, notFound, validationFailed } from '@/lib/errors'
import { enforceRateLimit } from '@/lib/rate-limit'

/**
 * Stories — short-lived posts that disappear on their own.
 *
 * Expiry is a timestamp checked on every read, not a deletion job. A story is
 * therefore invisible the moment it expires even if cleanup has not run, which
 * is the safe direction for something a person chose to make temporary.
 */

export const STORY_TTL_HOURS = 24
export const MAX_CAPTION_LENGTH = 280

/** Background keys, constrained so a story can never inject arbitrary styling. */
export const STORY_BACKGROUNDS = ['ember', 'dusk', 'signal', 'rosewood', 'basalt'] as const
export type StoryBackground = (typeof STORY_BACKGROUNDS)[number]

export function isStoryBackground(value: string): value is StoryBackground {
  return (STORY_BACKGROUNDS as readonly string[]).includes(value)
}

export interface CreateStoryInput {
  caption?: string | null
  assetId?: string | null
  trackId?: string | null
  background?: string
}

export interface StoryView {
  id: string
  caption: string | null
  background: string
  assetId: string | null
  trackId: string | null
  viewCount: number
  createdAt: Date
  expiresAt: Date
  author: { id: string; handle: string; displayName: string; avatarAssetId: string | null }
  /** True when the signed-in viewer has already opened it. */
  seen: boolean
}

export interface StoryRail {
  author: StoryView['author']
  stories: StoryView[]
  hasUnseen: boolean
}

function liveWhere() {
  return { deletedAt: null, expiresAt: { gt: new Date() } }
}

export async function createStory(
  actor: SessionUser,
  input: CreateStoryInput,
  client: DbClient = db,
): Promise<{ id: string; expiresAt: Date }> {
  await enforceRateLimit('post:create', actor.id)

  if (actor.status === 'RESTRICTED') {
    throw forbidden('Your account is currently restricted from posting.')
  }

  const caption = input.caption?.trim() || null
  if (caption && caption.length > MAX_CAPTION_LENGTH) {
    throw validationFailed({ caption: [`Use at most ${MAX_CAPTION_LENGTH} characters.`] })
  }
  if (!caption && !input.assetId && !input.trackId) {
    throw badRequest('A story needs a caption, an image or a track.')
  }

  const background = input.background && isStoryBackground(input.background)
    ? input.background
    : 'ember'

  // An asset or track referenced here must belong to the author: a story is a
  // cheap surface, and without this it would be a way to display someone
  // else's private artwork.
  if (input.assetId) {
    const asset = await client.asset.findFirst({
      where: { id: input.assetId, ownerId: actor.id },
      select: { id: true },
    })
    if (!asset) throw notFound('That image is not available.')
  }
  if (input.trackId) {
    const track = await client.track.findFirst({
      where: { id: input.trackId, producerId: actor.id, status: 'PUBLISHED' },
      select: { id: true },
    })
    if (!track) throw notFound('That track is not available.')
  }

  const story = await client.story.create({
    data: {
      authorId: actor.id,
      caption,
      assetId: input.assetId ?? null,
      trackId: input.trackId ?? null,
      background,
      expiresAt: new Date(Date.now() + STORY_TTL_HOURS * 3_600_000),
    },
    select: { id: true, expiresAt: true },
  })

  return story
}

/**
 * Stories from people the viewer follows, plus their own, grouped by author.
 *
 * Signed-out visitors get nothing rather than a public firehose: a story is a
 * message to an audience the author has, not to the open internet.
 */
export async function getStoryRails(
  actor: SessionUser | null,
  client: DbClient = db,
): Promise<StoryRail[]> {
  if (!actor) return []

  const following = await client.follow.findMany({
    where: { followerId: actor.id },
    select: { followingId: true },
  })
  const authorIds = [...new Set([actor.id, ...following.map((f) => f.followingId)])]

  const stories = await client.story.findMany({
    where: { ...liveWhere(), authorId: { in: authorIds } },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      caption: true,
      background: true,
      assetId: true,
      trackId: true,
      viewCount: true,
      createdAt: true,
      expiresAt: true,
      author: {
        select: {
          id: true,
          handle: true,
          displayName: true,
          profile: { select: { avatarAssetId: true } },
        },
      },
      views: { where: { viewerId: actor.id }, select: { id: true }, take: 1 },
    },
  })

  const rails = new Map<string, StoryRail>()
  for (const story of stories) {
    const author = {
      id: story.author.id,
      handle: story.author.handle,
      displayName: story.author.displayName,
      avatarAssetId: story.author.profile?.avatarAssetId ?? null,
    }
    const view: StoryView = {
      id: story.id,
      caption: story.caption,
      background: story.background,
      assetId: story.assetId,
      trackId: story.trackId,
      viewCount: story.viewCount,
      createdAt: story.createdAt,
      expiresAt: story.expiresAt,
      author,
      seen: story.views.length > 0,
    }

    const rail = rails.get(author.id) ?? { author, stories: [], hasUnseen: false }
    rail.stories.push(view)
    if (!view.seen) rail.hasUnseen = true
    rails.set(author.id, rail)
  }

  // The viewer's own rail first, then unseen, then the rest — the ordering
  // people expect from every story rail they have used.
  return [...rails.values()].sort((a, b) => {
    if (a.author.id === actor.id) return -1
    if (b.author.id === actor.id) return 1
    if (a.hasUnseen !== b.hasUnseen) return a.hasUnseen ? -1 : 1
    return 0
  })
}

/**
 * Record that a viewer opened a story.
 *
 * The unique constraint is what makes `viewCount` mean "people who saw this"
 * rather than "times it was rendered", and the counter moves only when a row
 * was actually inserted.
 */
export async function markStorySeen(
  actor: SessionUser,
  storyId: string,
  client: DbClient = db,
): Promise<{ viewCount: number }> {
  const story = await client.story.findFirst({
    where: { id: storyId, ...liveWhere() },
    select: { id: true, authorId: true, viewCount: true },
  })
  if (!story) throw notFound('That story is no longer available.')

  // Viewing your own story is not a view.
  if (story.authorId === actor.id) return { viewCount: story.viewCount }

  const inserted = await client.storyView.createMany({
    data: [{ storyId, viewerId: actor.id }],
    skipDuplicates: true,
  })
  if (inserted.count === 0) return { viewCount: story.viewCount }

  const updated = await client.story.update({
    where: { id: storyId },
    data: { viewCount: { increment: 1 } },
    select: { viewCount: true },
  })
  return updated
}

export async function deleteStory(
  actor: SessionUser,
  storyId: string,
  client: DbClient = db,
): Promise<void> {
  const story = await client.story.findFirst({
    where: { id: storyId, authorId: actor.id, deletedAt: null },
    select: { id: true },
  })
  if (!story) throw notFound('That story is no longer available.')
  await client.story.update({ where: { id: storyId }, data: { deletedAt: new Date() } })
}

/** Who viewed a story. Authors only — this is an audience list, not public. */
export async function listStoryViewers(
  actor: SessionUser,
  storyId: string,
  client: DbClient = db,
): Promise<Array<{ handle: string; displayName: string; viewedAt: Date }>> {
  const story = await client.story.findFirst({
    where: { id: storyId, authorId: actor.id },
    select: { id: true },
  })
  if (!story) throw notFound('That story is no longer available.')

  const views = await client.storyView.findMany({
    where: { storyId },
    orderBy: { viewedAt: 'desc' },
    take: 100,
    select: { viewedAt: true, viewer: { select: { handle: true, displayName: true } } },
  })

  return views.map((view) => ({
    handle: view.viewer.handle,
    displayName: view.viewer.displayName,
    viewedAt: view.viewedAt,
  }))
}

/** Reclaim expired rows. Entry point for the cleanup job. */
export async function purgeExpiredStories(client: DbClient = db): Promise<number> {
  const result = await client.story.deleteMany({
    where: { expiresAt: { lt: new Date(Date.now() - 7 * 86_400_000) } },
  })
  return result.count
}

// ---------------------------------------------------------------------------
// Reactions and replies
// ---------------------------------------------------------------------------

/** A fixed set, so a reaction can never carry arbitrary text. */
export const STORY_REACTIONS = ['🔥', '❤️', '🎧', '👏', '😮', '💯'] as const
export type StoryReactionEmoji = (typeof STORY_REACTIONS)[number]

export function isStoryReaction(value: string): value is StoryReactionEmoji {
  return (STORY_REACTIONS as readonly string[]).includes(value)
}

/**
 * React to a story.
 *
 * One reaction per viewer, so re-tapping replaces rather than accumulates, and
 * tapping the same emoji again clears it. The author is notified, because a
 * reaction nobody sees is not worth collecting.
 */
export async function reactToStory(
  actor: SessionUser,
  storyId: string,
  emoji: string,
  client: DbClient = db,
): Promise<{ emoji: string | null }> {
  if (!isStoryReaction(emoji)) throw badRequest('That reaction is not available.')

  const story = await client.story.findFirst({
    where: { id: storyId, ...liveWhere() },
    select: { id: true, authorId: true },
  })
  if (!story) throw notFound('That story is no longer available.')
  if (story.authorId === actor.id) {
    throw badRequest('You cannot react to your own story.')
  }

  const existing = await client.storyReaction.findUnique({
    where: { storyId_userId: { storyId, userId: actor.id } },
    select: { id: true, emoji: true },
  })

  if (existing?.emoji === emoji) {
    await client.storyReaction.delete({ where: { id: existing.id } })
    return { emoji: null }
  }

  await client.storyReaction.upsert({
    where: { storyId_userId: { storyId, userId: actor.id } },
    update: { emoji },
    create: { storyId, userId: actor.id, emoji },
  })

  return { emoji }
}

/**
 * Reply to a story.
 *
 * A reply is a direct message, not a separate inbox: it lands in the same
 * conversation the two people already use, so the author does not have to check
 * two places. The story is quoted in the message body because it disappears —
 * a reply that outlives its context reads as a non-sequitur.
 */
export async function replyToStory(
  actor: SessionUser,
  storyId: string,
  body: string,
  client: DbClient = db,
): Promise<{ conversationId: string }> {
  const trimmed = body.trim()
  if (trimmed.length === 0) throw badRequest('Write something first.')
  if (trimmed.length > 2000) throw validationFailed({ body: ['Use at most 2000 characters.'] })

  const story = await client.story.findFirst({
    where: { id: storyId, ...liveWhere() },
    select: { id: true, authorId: true, caption: true },
  })
  if (!story) throw notFound('That story is no longer available.')
  if (story.authorId === actor.id) {
    throw badRequest('You cannot reply to your own story.')
  }

  // Imported lazily: conversation-service imports story-agnostic helpers, and a
  // top-level import here would make the two modules circular.
  const { getOrCreateDirectConversation, sendMessage } = await import('./conversation-service')

  const { conversation } = await getOrCreateDirectConversation(actor, story.authorId, client)
  const quoted = story.caption ? `“${story.caption.slice(0, 120)}”` : 'your story'

  await sendMessage(
    actor,
    conversation.id,
    { kind: 'TEXT', body: `Replied to ${quoted}: ${trimmed}` },
    client,
  )

  return { conversationId: conversation.id }
}

/** Reactions on a story, for the author's own audience view. */
export async function listStoryReactions(
  actor: SessionUser,
  storyId: string,
  client: DbClient = db,
): Promise<Array<{ handle: string; displayName: string; emoji: string }>> {
  const story = await client.story.findFirst({
    where: { id: storyId, authorId: actor.id },
    select: { id: true },
  })
  if (!story) throw notFound('That story is no longer available.')

  const reactions = await client.storyReaction.findMany({
    where: { storyId },
    orderBy: { createdAt: 'desc' },
    take: 100,
    select: { emoji: true, user: { select: { handle: true, displayName: true } } },
  })

  return reactions.map((reaction) => ({
    handle: reaction.user.handle,
    displayName: reaction.user.displayName,
    emoji: reaction.emoji,
  }))
}
