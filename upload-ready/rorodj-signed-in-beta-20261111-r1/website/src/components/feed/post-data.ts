import { readWaveformPeaks } from '@/lib/audio/waveform'
import 'server-only'
import type { SessionUser } from '@/lib/auth'
import { resolveAssetUrls } from '@/lib/asset-url'
import { db } from '@/lib/db'
import { listComments, type FeedPost } from '@/server/services/feed-service'
import type { PlayerTrack } from '@/components/player/player-store'
import type { PostCardData } from './post-card'
import type { CommentView } from './post-engagement'

/**
 * Turn the rows `feed-service` returned into everything a card needs to render.
 *
 * The posts arriving here have already passed the service's visibility
 * predicate, so this only ever adds presentation: asset URLs, the viewer's own
 * like/save rows, and the comment threads — which are read back through
 * `listComments`, so a comment on a post the viewer may not see cannot appear
 * even if the id were guessed.
 *
 * Everything is batched: one query for the tracks, one for the assets, one for
 * the viewer's reactions, one for their saves.
 */

export interface PostReason {
  code: string
  text: string
}

export async function buildPostCards(
  actor: SessionUser | null,
  posts: FeedPost[],
  reasonsByPost: Map<string, PostReason[]> = new Map(),
): Promise<PostCardData[]> {
  if (posts.length === 0) return []

  const postIds = posts.map((post) => post.id)
  const trackIds = posts.flatMap((post) => (post.track ? [post.track.id] : []))

  const trackRows = trackIds.length
    ? await db.track.findMany({
        where: { id: { in: trackIds } },
        select: {
          id: true,
          slug: true,
          title: true,
          artworkAssetId: true,
          previewAssetId: true,
          durationSeconds: true,
          waveformPeaks: true,
          producer: { select: { handle: true, displayName: true } },
          // "From" price is the cheapest active licence, exactly as the
          // marketplace computes it — there is no denormalised column to trust.
          licenceOptions: {
            where: { isActive: true },
            orderBy: { priceMinor: 'asc' },
            take: 1,
            select: { priceMinor: true, currency: true },
          },
        },
      })
    : []
  const trackById = new Map(trackRows.map((track) => [track.id, track]))

  const commentPages = await Promise.all(
    posts.map(async (post) =>
      post.commentCount > 0
        ? [post.id, (await listComments(actor, { postId: post.id }, { limit: 50 })).items] as const
        : ([post.id, []] as const),
    ),
  )

  const urls = await resolveAssetUrls([
    ...posts.map((post) => post.author.profile?.avatarAssetId),
    ...posts.flatMap((post) => post.media.map((item) => item.assetId)),
    ...trackRows.map((track) => track.artworkAssetId),
    ...trackRows.map((track) => track.previewAssetId),
    ...commentPages.flatMap(([, comments]) =>
      comments.map((comment) => comment.author.profile?.avatarAssetId),
    ),
  ])

  const [likedRows, savedRows] = actor
    ? await Promise.all([
        db.reaction.findMany({
          where: { userId: actor.id, postId: { in: postIds } },
          select: { postId: true },
        }),
        db.postSave.findMany({
          where: { userId: actor.id, postId: { in: postIds } },
          select: { postId: true },
        }),
      ])
    : [[], []]

  const liked = new Set(likedRows.flatMap((row) => (row.postId ? [row.postId] : [])))
  const saved = new Set(savedRows.map((row) => row.postId))

  const commentsByPost = new Map<string, CommentView[]>(
    commentPages.map(([postId, comments]) => [
      postId,
      comments.map((comment) => ({
        id: comment.id,
        parentId: comment.parentId,
        authorHandle: comment.author.handle,
        authorName: comment.author.displayName,
        avatarUrl: comment.author.profile?.avatarAssetId
          ? (urls.get(comment.author.profile.avatarAssetId) ?? null)
          : null,
        body: comment.body,
        createdAt: comment.createdAt.toISOString(),
        likeCount: comment.likeCount,
        replyCount: comment.replyCount,
      })),
    ]),
  )

  return posts.map((post) => {
    const track = post.track ? trackById.get(post.track.id) : undefined
    const previewUrl = track?.previewAssetId ? (urls.get(track.previewAssetId) ?? null) : null
    const artworkUrl = track?.artworkAssetId ? (urls.get(track.artworkAssetId) ?? null) : null

    const playable: PlayerTrack | null =
      track && previewUrl
        ? {
            id: track.id,
            slug: track.slug,
            title: track.title,
            producerHandle: track.producer.handle,
            producerName: track.producer.displayName,
            artworkUrl,
            previewUrl,
            durationSeconds: track.durationSeconds,
            waveformPeaks: readWaveformPeaks(track.waveformPeaks),
            fromPriceMinor: track.licenceOptions[0]?.priceMinor ?? null,
            currency: track.licenceOptions[0]?.currency ?? 'EUR',
          }
        : null

    return {
      id: post.id,
      kind: post.kind,
      seekingRoles: post.seekingRoles ?? [],
      body: post.body,
      createdAt: post.createdAt,
      genres: post.genres,
      tags: post.tags,
      author: {
        id: post.author.id,
        handle: post.author.handle,
        displayName: post.author.displayName,
        avatarUrl: post.author.profile?.avatarAssetId
          ? (urls.get(post.author.profile.avatarAssetId) ?? null)
          : null,
        city: post.author.profile?.city ?? null,
        country: post.author.profile?.country ?? null,
      },
      mediaUrls: post.media.flatMap((item) => {
        const url = urls.get(item.assetId)
        return url ? [url] : []
      }),
      track: track
        ? {
            slug: track.slug,
            title: track.title,
            artworkUrl,
            durationSeconds: track.durationSeconds,
            playable,
          }
        : null,
      likeCount: post.likeCount,
      commentCount: post.commentCount,
      saveCount: post.saveCount,
      shareCount: post.shareCount,
      viewerLiked: liked.has(post.id),
      viewerSaved: saved.has(post.id),
      comments: commentsByPost.get(post.id) ?? [],
      reasons: reasonsByPost.get(post.id) ?? [],
    }
  })
}

/** The playable subset, in view order — the queue the player is handed. */
export function playableQueue(cards: PostCardData[]): PlayerTrack[] {
  return cards.flatMap((card) => (card.track?.playable ? [card.track.playable] : []))
}
