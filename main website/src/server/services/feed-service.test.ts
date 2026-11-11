import { describe, expect, it, vi } from 'vitest'
import type { Prisma } from '@/generated/prisma'
import type { SessionUser } from '@/lib/auth'
import type { DbClient } from '@/lib/db'

vi.mock('./notification-service', () => ({ notify: vi.fn(async () => null) }))

const {
  addComment,
  createPost,
  deletePost,
  followingFeed,
  getPost,
  postVisibilityWhere,
  savePost,
  toggleReaction,
} = await import('./feed-service')

const actor: SessionUser = {
  id: 'viewer',
  email: 'nova@example.com',
  emailVerifiedAt: new Date(),
  handle: 'novasound',
  handleDisplay: 'novasound',
  displayName: 'Nova',
  role: 'PRODUCER',
  staffRole: null,
  status: 'ACTIVE',
}
const staff: SessionUser = { ...actor, id: 'staff-1', staffRole: 'MODERATOR' }

/* eslint-disable @typescript-eslint/no-explicit-any */
interface FeedFixtures {
  post?: any
  track?: any
  comment?: any
  assets?: any[]
  reaction?: any
}

function fakeClient(fixtures: FeedFixtures = {}) {
  const calls = { where: [] as any[], created: [] as any[], updates: [] as any[], deletes: [] as any[] }
  const counters = { likeCount: 3, commentCount: 2, saveCount: 1 }

  const client = {
    post: {
      findFirst: async ({ where }: any) => {
        calls.where.push(where)
        return fixtures.post ?? null
      },
      findMany: async ({ where }: any) => {
        calls.where.push(where)
        return []
      },
      findUnique: async () => ({ ...counters }),
      create: async ({ data }: any) => {
        calls.created.push(data)
        return { id: 'post-new', ...data, author: {}, media: [], track: null }
      },
      update: async ({ where, data }: any) => {
        calls.updates.push({ where, data })
        if (data.likeCount?.increment) counters.likeCount += 1
        if (data.likeCount?.decrement) counters.likeCount -= 1
        if (data.saveCount?.increment) counters.saveCount += 1
        if (data.saveCount?.decrement) counters.saveCount -= 1
        if (data.commentCount?.increment) counters.commentCount += 1
        return { ...counters }
      },
      updateMany: async ({ where }: any) => {
        calls.where.push(where)
        const ownershipMatches = !where.authorId || where.authorId === fixtures.post?.authorId
        return { count: fixtures.post && ownershipMatches ? 1 : 0 }
      },
    },
    track: {
      findFirst: async ({ where }: any) => {
        calls.where.push(where)
        return fixtures.track ?? null
      },
      update: async ({ data }: any) => {
        calls.updates.push({ data })
        return { likeCount: 1 }
      },
    },
    comment: {
      findFirst: async ({ where }: any) => {
        calls.where.push(where)
        return fixtures.comment ?? null
      },
      create: async ({ data }: any) => {
        calls.created.push(data)
        return { id: 'comment-new', ...data, author: {} }
      },
      update: async ({ where, data }: any) => {
        calls.updates.push({ where, data })
        return { likeCount: 1 }
      },
    },
    reaction: {
      findUnique: async () => fixtures.reaction ?? null,
      create: async ({ data }: any) => {
        calls.created.push(data)
        return { id: 'reaction-new', ...data }
      },
      delete: async ({ where }: any) => {
        calls.deletes.push(where)
        return { id: where.id }
      },
    },
    postSave: {
      createMany: async ({ data }: any) => {
        calls.created.push(...data)
        return { count: 1 }
      },
      deleteMany: async () => ({ count: 1 }),
    },
    asset: {
      findMany: async ({ where }: any) => {
        calls.where.push(where)
        return fixtures.assets ?? []
      },
    },
    profile: { findUnique: async () => null },
  }

  return { client: client as unknown as DbClient, calls, counters }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

function visibilityBranches(where: Prisma.PostWhereInput) {
  return (where.OR ?? []) as Prisma.PostWhereInput[]
}

describe('postVisibilityWhere', () => {
  it('shows an anonymous viewer public posts only', () => {
    const where = postVisibilityWhere(null)
    expect(where.visibility).toBe('PUBLIC')
    expect(where.OR).toBeUndefined()
    expect(where.deletedAt).toBeNull()
    expect(where.isHidden).toBe(false)
  })

  it('never exposes a post from a suspended or deleted account', () => {
    for (const viewer of [null, 'viewer']) {
      const author = postVisibilityWhere(viewer).author as Prisma.UserWhereInput
      expect(author.deletedAt).toBeNull()
      expect(author.status).toEqual({ notIn: ['SUSPENDED', 'DEACTIVATED'] })
    }
  })

  it('gives a signed-in viewer exactly four ways to see a post', () => {
    const branches = visibilityBranches(postVisibilityWhere('viewer'))
    expect(branches).toHaveLength(4)
    expect(branches[0]).toEqual({ authorId: 'viewer' })
    expect(branches[1]?.visibility).toBe('PUBLIC')
  })

  it('does not let a private account\'s PUBLIC post reach a stranger', () => {
    // Going private has to cover what is already posted, not only what comes
    // next — otherwise the flag is close to useless, since the posts someone
    // wants hidden are usually the ones already there.
    const publicBranch = visibilityBranches(postVisibilityWhere('viewer')).find(
      (branch) => branch.visibility === 'PUBLIC',
    )
    const author = publicBranch?.author as Prisma.UserWhereInput
    expect(author.OR).toEqual([
      { profile: { is: { isPrivate: false } } },
      { profile: { is: null } },
      { connectionsSent: { some: { addresseeId: 'viewer', status: 'ACCEPTED' } } },
      { connectionsReceived: { some: { requesterId: 'viewer', status: 'ACCEPTED' } } },
    ])
  })

  it('hides a private account entirely from a signed-out visitor', () => {
    const author = postVisibilityWhere(null).author as Prisma.UserWhereInput
    expect(author.OR).toEqual([
      { profile: { is: { isPrivate: false } } },
      { profile: { is: null } },
    ])
  })

  it('requires a follow row for a FOLLOWERS post', () => {
    const followers = visibilityBranches(postVisibilityWhere('viewer')).find(
      (branch) => branch.visibility === 'FOLLOWERS',
    )
    expect(followers?.author).toEqual({ followers: { some: { followerId: 'viewer' } } })
  })

  it('requires an accepted connection in either direction for a CONNECTIONS post', () => {
    const connections = visibilityBranches(postVisibilityWhere('viewer')).find(
      (branch) => branch.visibility === 'CONNECTIONS',
    )
    const author = connections?.author as Prisma.UserWhereInput
    expect(author.OR).toEqual([
      { connectionsSent: { some: { addresseeId: 'viewer', status: 'ACCEPTED' } } },
      { connectionsReceived: { some: { requesterId: 'viewer', status: 'ACCEPTED' } } },
    ])
  })

  it('drops posts by anyone on either side of a block', () => {
    const author = postVisibilityWhere('viewer').author as Prisma.UserWhereInput
    expect(author.blocksMade).toEqual({ none: { blockedId: 'viewer' } })
    expect(author.blocksReceived).toEqual({ none: { blockerId: 'viewer' } })
  })
})

describe('followingFeed', () => {
  it('keeps the visibility predicate as its own conjunct rather than merging it away', async () => {
    const { client, calls } = fakeClient()
    await followingFeed(actor, {}, client)

    const where = calls.where[0] as Prisma.PostWhereInput
    const conjuncts = where.AND as Prisma.PostWhereInput[]
    expect(conjuncts).toHaveLength(2)
    // The visibility rules survive intact next to the "who I follow" clause.
    expect(visibilityBranches(conjuncts[0])).toHaveLength(4)
    expect(conjuncts[1].OR).toEqual([
      { authorId: 'viewer' },
      { author: { followers: { some: { followerId: 'viewer' } } } },
    ])
  })

  it('is chronological, newest first — no engagement ordering', async () => {
    const { client } = fakeClient()
    const spy = vi.spyOn(
      client.post as unknown as { findMany: (args: unknown) => Promise<unknown> },
      'findMany',
    )
    await followingFeed(actor, {}, client)

    const args = spy.mock.calls[0][0] as { orderBy: unknown }
    expect(args.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }])
  })
})

describe('getPost', () => {
  it('applies the visibility predicate in the query itself', async () => {
    const { client, calls } = fakeClient({ post: { id: 'p1' } })
    await getPost(actor, 'p1', client)
    expect(calls.where[0]).toMatchObject({ id: 'p1', isHidden: false, deletedAt: null })
    expect(visibilityBranches(calls.where[0])).toHaveLength(4)
  })

  it('reports an invisible post as missing', async () => {
    const { client } = fakeClient({ post: null })
    await expect(getPost(actor, 'p1', client)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})

describe('createPost', () => {
  it('refuses a track post about a track the actor does not own', async () => {
    const { client, calls } = fakeClient({ track: null })
    await expect(
      createPost(actor, { kind: 'NEW_TRACK', trackId: 't1', body: 'out now' }, client),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(calls.where[0]).toMatchObject({ id: 't1', producerId: 'viewer', deletedAt: null })
  })

  it('requires a track for a release post', async () => {
    const { client } = fakeClient()
    await expect(createPost(actor, { kind: 'RELEASE', body: 'out now' }, client)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    })
  })

  it('refuses an empty post', async () => {
    const { client } = fakeClient()
    await expect(createPost(actor, { body: '   ' }, client)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
  })

  it('refuses images the actor does not own', async () => {
    const { client } = fakeClient({ assets: [] })
    await expect(
      createPost(actor, { body: 'look', mediaAssetIds: ['a1'] }, client),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('refuses to post from a restricted account', async () => {
    const { client } = fakeClient()
    await expect(
      createPost({ ...actor, status: 'RESTRICTED' }, { body: 'hello' }, client),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('defaults to a public text post and normalises its terms', async () => {
    const { client, calls } = fakeClient()
    await createPost(actor, { body: 'hello', genres: ['Trap', 'trap'], tags: [' Beat '] }, client)
    expect(calls.created[0]).toMatchObject({
      authorId: 'viewer',
      kind: 'TEXT',
      visibility: 'PUBLIC',
      genres: ['trap'],
      tags: ['beat'],
    })
  })
})

describe('deletePost', () => {
  it('scopes a normal delete to the author', async () => {
    const { client, calls } = fakeClient({ post: { id: 'p1', authorId: 'viewer' } })
    await deletePost(actor, 'p1', client)
    expect(calls.where[0]).toMatchObject({ id: 'p1', authorId: 'viewer', deletedAt: null })
  })

  it('does not restrict staff to their own posts', async () => {
    const { client, calls } = fakeClient({ post: { id: 'p1', authorId: 'someone-else' } })
    await deletePost(staff, 'p1', client)
    expect(calls.where[0].authorId).toBeUndefined()
  })

  it('soft-deletes rather than removing the row', async () => {
    const { client } = fakeClient({ post: { id: 'p1', authorId: 'viewer' } })
    await deletePost(actor, 'p1', client)
    // updateMany with deletedAt is the only write; there is no delete on post.
    expect((client as unknown as { post: Record<string, unknown> }).post.delete).toBeUndefined()
  })
})

describe('addComment', () => {
  it('refuses a comment on a post the viewer cannot see', async () => {
    const { client } = fakeClient({ post: null })
    await expect(addComment(actor, { postId: 'p1', body: 'nice' }, client)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  })

  it('respects a track that has comments turned off', async () => {
    const { client } = fakeClient({
      track: { id: 't1', producerId: 'other', allowComments: false },
    })
    await expect(addComment(actor, { trackId: 't1', body: 'nice' }, client)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
  })

  it('increments the post comment count in the same call that writes the comment', async () => {
    const { client, calls, counters } = fakeClient({ post: { id: 'p1', authorId: 'other' } })
    await addComment(actor, { postId: 'p1', body: 'nice one' }, client)

    expect(calls.created[0]).toMatchObject({ authorId: 'viewer', postId: 'p1', body: 'nice one' })
    expect(counters.commentCount).toBe(3)
  })

  it('refuses a comment that belongs to both a post and a track', async () => {
    const { client } = fakeClient()
    await expect(
      addComment(actor, { postId: 'p1', trackId: 't1', body: 'nice' }, client),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  })
})

describe('toggleReaction', () => {
  it('adds a reaction and moves the counter once', async () => {
    const { client, calls, counters } = fakeClient({ post: { id: 'p1', authorId: 'other' } })
    const result = await toggleReaction(actor, 'POST', 'p1', client)

    expect(result).toEqual({ reacted: true, likeCount: 4 })
    expect(calls.created[0]).toMatchObject({ userId: 'viewer', target: 'POST', postId: 'p1' })
    expect(counters.likeCount).toBe(4)
  })

  it('removes an existing reaction and puts the counter back', async () => {
    const { client, counters } = fakeClient({
      post: { id: 'p1', authorId: 'other' },
      reaction: { id: 'r1' },
    })
    const result = await toggleReaction(actor, 'POST', 'p1', client)

    expect(result).toEqual({ reacted: false, likeCount: 2 })
    expect(counters.likeCount).toBe(2)
  })

  it('refuses to react to a post the viewer cannot see', async () => {
    const { client } = fakeClient({ post: null })
    await expect(toggleReaction(actor, 'POST', 'p1', client)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  })
})

describe('savePost', () => {
  it('checks visibility before saving', async () => {
    const { client } = fakeClient({ post: null })
    await expect(savePost(actor, 'p1', client)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('counts a save once', async () => {
    const { client, counters } = fakeClient({ post: { id: 'p1' } })
    const result = await savePost(actor, 'p1', client)
    expect(result.saved).toBe(true)
    expect(counters.saveCount).toBe(2)
  })
})
