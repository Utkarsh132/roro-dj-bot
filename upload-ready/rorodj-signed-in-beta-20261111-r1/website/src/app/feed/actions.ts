'use server'

import { revalidatePath } from 'next/cache'
import { requireUser } from '@/lib/auth'
import { resolveAssetUrl } from '@/lib/asset-url'
import { toAppError } from '@/lib/errors'
import {
  addComment,
  createPost,
  savePost,
  toggleReaction,
  unsavePost,
} from '@/server/services/feed-service'
import type { CommentResult, CommentView, LikeResult, SaveResult } from '@/components/feed/post-engagement'

/**
 * Feed engagement writes.
 *
 * Every one of these calls the service with the signed-in actor and lets it do
 * the work: the service owns visibility, rate limiting, the unique index that
 * makes a double click idempotent, and the counter update in the same
 * transaction as the row. Nothing here touches a counter directly, so the
 * numbers the feed renders are always the database's numbers.
 */

function failure(error: unknown): { ok: false; error: string } {
  return { ok: false, error: toAppError(error).message }
}

export async function toggleLikeAction(postId: string): Promise<LikeResult> {
  try {
    const actor = await requireUser()
    const result = await toggleReaction(actor, 'POST', postId)
    revalidatePath('/feed')
    revalidatePath(`/feed/${postId}`)
    return { ok: true, liked: result.reacted, likeCount: result.likeCount }
  } catch (error) {
    return failure(error)
  }
}

export async function toggleSaveAction(postId: string, currentlySaved: boolean): Promise<SaveResult> {
  try {
    const actor = await requireUser()
    const result = currentlySaved ? await unsavePost(actor, postId) : await savePost(actor, postId)
    revalidatePath('/feed')
    revalidatePath(`/feed/${postId}`)
    return { ok: true, saved: result.saved, saveCount: result.saveCount }
  } catch (error) {
    return failure(error)
  }
}

export async function addCommentAction(
  postId: string,
  parentId: string | null,
  body: string,
): Promise<CommentResult> {
  try {
    const actor = await requireUser()
    const comment = await addComment(actor, {
      postId,
      ...(parentId ? { parentId } : {}),
      body,
    })

    const avatarUrl = await resolveAssetUrl(comment.author.profile?.avatarAssetId)
    const view: CommentView = {
      id: comment.id,
      parentId: comment.parentId,
      authorHandle: comment.author.handle,
      authorName: comment.author.displayName,
      avatarUrl,
      body: comment.body,
      createdAt: comment.createdAt.toISOString(),
      likeCount: comment.likeCount,
      replyCount: comment.replyCount,
    }

    revalidatePath('/feed')
    revalidatePath(`/feed/${postId}`)
    return { ok: true, comment: view }
  } catch (error) {
    return failure(error)
  }
}

export interface CreatePostResult {
  ok: boolean
  error?: string
  fieldErrors?: Record<string, string[]>
}

/**
 * Publish a post.
 *
 * The service owns the rules — rate limiting, the restricted-account check, the
 * body length ceiling, and the requirement that a track-shaped post actually
 * references a track. This only shapes the form input and reports back.
 */
export async function createPostAction(formData: FormData): Promise<CreatePostResult> {
  try {
    const actor = await requireUser()

    const kind = String(formData.get('kind') ?? 'TEXT') as Parameters<typeof createPost>[1]['kind']
    const visibility = String(
      formData.get('visibility') ?? 'PUBLIC',
    ) as Parameters<typeof createPost>[1]['visibility']
    const body = String(formData.get('body') ?? '').trim()
    const trackId = String(formData.get('trackId') ?? '').trim() || null
    // Ids only. The service checks each asset belongs to the author, so a
    // borrowed id cannot put someone else's image in your post.
    const mediaAssetIds = formData
      .getAll('mediaAssetIds')
      .map((value) => String(value).trim())
      .filter(Boolean)

    // Which roles the post is about. The service confines these to the two
    // kinds they mean something for and drops anything outside the taxonomy,
    // so nothing here has to be trusted.
    const seekingRoles = formData
      .getAll('seekingRoles')
      .map((value) => String(value).trim())
      .filter(Boolean)

    await createPost(actor, {
      kind,
      visibility,
      body: body || null,
      trackId,
      mediaAssetIds,
      seekingRoles,
    })

    revalidatePath('/feed')
    return { ok: true }
  } catch (error) {
    const appError = toAppError(error)
    return { ok: false, error: appError.message, fieldErrors: appError.fieldErrors }
  }
}
