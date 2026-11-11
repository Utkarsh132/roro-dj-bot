import { describe, expect, it, vi } from 'vitest'
import type { ConnectionStatus } from '@/generated/prisma'
import type { SessionUser } from '@/lib/auth'
import type { DbClient } from '@/lib/db'

vi.mock('./notification-service', () => ({ notify: vi.fn(async () => null) }))

const {
  acceptConnection,
  block,
  connectionTransition,
  declineConnection,
  follow,
  sendConnectionRequest,
  unfollow,
  withdrawConnection,
} = await import('./network-service')

const actor: SessionUser = {
  id: 'u1',
  email: 'nova@example.com',
  emailVerifiedAt: new Date(),
  handle: 'novasound',
  handleDisplay: 'novasound',
  displayName: 'Nova',
  role: 'PRODUCER',
  staffRole: null,
  status: 'ACTIVE',
}
const other: SessionUser = { ...actor, id: 'u2', handle: 'darkmatter', displayName: 'Dark' }

/* eslint-disable @typescript-eslint/no-explicit-any */
interface GraphState {
  users: Record<string, { id: string; followerCount: number; followingCount: number; status?: string }>
  follows: Array<{ followerId: string; followingId: string }>
  connections: any[]
  blocks: Array<{ blockerId: string; blockedId: string }>
}

function graph(): GraphState {
  return {
    users: {
      u1: { id: 'u1', followerCount: 0, followingCount: 0 },
      u2: { id: 'u2', followerCount: 0, followingCount: 0 },
    },
    follows: [],
    connections: [],
    blocks: [],
  }
}

function fakeClient(state: GraphState) {
  const client = {
    user: {
      findFirst: async ({ where }: any) => {
        const user = state.users[where.id]
        if (!user) return null
        const viewer = where.blocksMade?.none?.blockedId
        if (viewer && state.blocks.some((b) => b.blockerId === user.id && b.blockedId === viewer)) return null
        if (viewer && state.blocks.some((b) => b.blockerId === viewer && b.blockedId === user.id)) return null
        return { ...user, displayName: `name-${user.id}`, handle: `handle-${user.id}` }
      },
      findUnique: async ({ where }: any) => {
        const user = state.users[where.id]
        return user ? { ...user } : null
      },
      update: async ({ where, data }: any) => {
        const user = state.users[where.id]
        for (const [field, change] of Object.entries<any>(data)) {
          if (change.increment) user[field as 'followerCount'] += change.increment
          if (change.decrement) user[field as 'followerCount'] -= change.decrement
        }
        return { ...user }
      },
    },
    follow: {
      createMany: async ({ data }: any) => {
        let count = 0
        for (const row of data) {
          const exists = state.follows.some(
            (f) => f.followerId === row.followerId && f.followingId === row.followingId,
          )
          if (!exists) {
            state.follows.push(row)
            count += 1
          }
        }
        return { count }
      },
      deleteMany: async ({ where }: any) => {
        const before = state.follows.length
        state.follows = state.follows.filter(
          (f) => !(f.followerId === where.followerId && f.followingId === where.followingId),
        )
        return { count: before - state.follows.length }
      },
    },
    block: {
      findFirst: async () => null,
      createMany: async ({ data }: any) => {
        let count = 0
        for (const row of data) {
          if (!state.blocks.some((b) => b.blockerId === row.blockerId && b.blockedId === row.blockedId)) {
            state.blocks.push(row)
            count += 1
          }
        }
        return { count }
      },
    },
    connection: {
      findUnique: async ({ where }: any) => {
        const key = where.requesterId_addresseeId
        return (
          state.connections.find(
            (c) => c.requesterId === key.requesterId && c.addresseeId === key.addresseeId,
          ) ?? null
        )
      },
      findFirst: async ({ where }: any) =>
        state.connections.find(
          (c) => c.id === where.id && where.OR.some((clause: any) => matchesMembership(c, clause)),
        ) ?? null,
      create: async ({ data }: any) => {
        const row = { id: `c${state.connections.length + 1}`, ...data }
        state.connections.push(row)
        return { ...row }
      },
      update: async ({ where, data }: any) => {
        const row = state.connections.find((c) => c.id === where.id)
        Object.assign(row, data)
        return { ...row }
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0
        for (const row of state.connections) {
          const inScope = where.OR.some(
            (clause: any) => row.requesterId === clause.requesterId && row.addresseeId === clause.addresseeId,
          )
          if (inScope && where.status.in.includes(row.status)) {
            Object.assign(row, data)
            count += 1
          }
        }
        return { count }
      },
    },
  }

  const matchesMembership = (row: any, clause: any) =>
    (clause.requesterId && row.requesterId === clause.requesterId) ||
    (clause.addresseeId && row.addresseeId === clause.addresseeId)

  return client as unknown as DbClient
}
/* eslint-enable @typescript-eslint/no-explicit-any */

describe('follow counters', () => {
  it('moves both counters exactly once', async () => {
    const state = graph()
    const client = fakeClient(state)

    const first = await follow(actor, 'u2', client)
    expect(first.changed).toBe(true)
    expect(state.users.u2.followerCount).toBe(1)
    expect(state.users.u1.followingCount).toBe(1)
  })

  it('is idempotent: a repeated follow does not double the count', async () => {
    const state = graph()
    const client = fakeClient(state)

    await follow(actor, 'u2', client)
    const second = await follow(actor, 'u2', client)

    expect(second.changed).toBe(false)
    expect(state.follows).toHaveLength(1)
    expect(state.users.u2.followerCount).toBe(1)
    expect(state.users.u1.followingCount).toBe(1)
  })

  it('leaves the counters at zero when unfollowing something that was not followed', async () => {
    const state = graph()
    const client = fakeClient(state)

    const result = await unfollow(actor, 'u2', client)
    expect(result.changed).toBe(false)
    expect(state.users.u2.followerCount).toBe(0)
    expect(state.users.u1.followingCount).toBe(0)
  })

  it('returns to zero after follow then unfollow', async () => {
    const state = graph()
    const client = fakeClient(state)

    await follow(actor, 'u2', client)
    await unfollow(actor, 'u2', client)

    expect(state.follows).toHaveLength(0)
    expect(state.users.u2.followerCount).toBe(0)
    expect(state.users.u1.followingCount).toBe(0)
  })

  it('refuses a self-follow', async () => {
    const client = fakeClient(graph())
    await expect(follow(actor, 'u1', client)).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  })

  it('refuses to follow across a block, and says only that the account is unavailable', async () => {
    const state = graph()
    state.blocks.push({ blockerId: 'u2', blockedId: 'u1' })
    const client = fakeClient(state)

    await expect(follow(actor, 'u2', client)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(state.follows).toHaveLength(0)
  })
})

describe('block', () => {
  it('removes follows in both directions and corrects all four counters', async () => {
    const state = graph()
    const client = fakeClient(state)

    await follow(actor, 'u2', client)
    await follow(other, 'u1', client)
    expect(state.follows).toHaveLength(2)

    const result = await block(actor, 'u2', 'Harassment', client)

    expect(result.followsRemoved).toBe(2)
    expect(state.follows).toHaveLength(0)
    expect(state.users.u1).toMatchObject({ followerCount: 0, followingCount: 0 })
    expect(state.users.u2).toMatchObject({ followerCount: 0, followingCount: 0 })
  })

  it('cancels a live connection between the two accounts', async () => {
    const state = graph()
    const client = fakeClient(state)

    await sendConnectionRequest(actor, 'u2', 'Let us work together', client)
    await block(actor, 'u2', null, client)

    expect(state.connections[0].status).toBe('WITHDRAWN')
  })
})

describe('connectionTransition', () => {
  const cases: Array<[ConnectionStatus | null, 'SEND' | 'ACCEPT' | 'DECLINE' | 'WITHDRAW', 'REQUESTER' | 'ADDRESSEE', boolean, ConnectionStatus | undefined]> = [
    [null, 'SEND', 'REQUESTER', true, 'PENDING'],
    ['DECLINED', 'SEND', 'REQUESTER', true, 'PENDING'],
    ['WITHDRAWN', 'SEND', 'REQUESTER', true, 'PENDING'],
    ['PENDING', 'SEND', 'REQUESTER', false, undefined],
    ['ACCEPTED', 'SEND', 'REQUESTER', false, undefined],
    ['PENDING', 'ACCEPT', 'ADDRESSEE', true, 'ACCEPTED'],
    ['PENDING', 'DECLINE', 'ADDRESSEE', true, 'DECLINED'],
    ['PENDING', 'WITHDRAW', 'REQUESTER', true, 'WITHDRAWN'],
    ['ACCEPTED', 'ACCEPT', 'ADDRESSEE', false, undefined],
    ['DECLINED', 'ACCEPT', 'ADDRESSEE', false, undefined],
  ]

  it.each(cases)('%s + %s by %s', (current, action, role, ok, next) => {
    const result = connectionTransition(current, action, role)
    expect(result.ok).toBe(ok)
    expect(result.next).toBe(next)
  })

  it('never lets the requester accept their own request', () => {
    expect(connectionTransition('PENDING', 'ACCEPT', 'REQUESTER').ok).toBe(false)
    expect(connectionTransition('PENDING', 'DECLINE', 'REQUESTER').ok).toBe(false)
  })

  it('never lets the addressee withdraw', () => {
    expect(connectionTransition('PENDING', 'WITHDRAW', 'ADDRESSEE').ok).toBe(false)
  })
})

describe('connection flow', () => {
  it('walks request → accept', async () => {
    const state = graph()
    const client = fakeClient(state)

    const request = await sendConnectionRequest(actor, 'u2', null, client)
    expect(request.status).toBe('PENDING')

    const accepted = await acceptConnection(other, request.id, client)
    expect(accepted.status).toBe('ACCEPTED')
    expect(accepted.respondedAt).toBeInstanceOf(Date)
  })

  it('refuses a second request while one is pending', async () => {
    const state = graph()
    const client = fakeClient(state)

    await sendConnectionRequest(actor, 'u2', null, client)
    await expect(sendConnectionRequest(actor, 'u2', null, client)).rejects.toMatchObject({
      code: 'CONFLICT',
    })
  })

  it('accepts the existing request instead of creating a mirrored one', async () => {
    const state = graph()
    const client = fakeClient(state)

    const outgoing = await sendConnectionRequest(actor, 'u2', null, client)
    const result = await sendConnectionRequest(other, 'u1', null, client)

    expect(state.connections).toHaveLength(1)
    expect(result.id).toBe(outgoing.id)
    expect(result.status).toBe('ACCEPTED')
  })

  it('lets a declined request be sent again', async () => {
    const state = graph()
    const client = fakeClient(state)

    const request = await sendConnectionRequest(actor, 'u2', null, client)
    await declineConnection(other, request.id, client)

    const again = await sendConnectionRequest(actor, 'u2', null, client)
    expect(again.status).toBe('PENDING')
    expect(state.connections).toHaveLength(1)
  })

  it('refuses to withdraw a request the actor did not send', async () => {
    const state = graph()
    const client = fakeClient(state)

    const request = await sendConnectionRequest(actor, 'u2', null, client)
    await expect(withdrawConnection(other, request.id, client)).rejects.toMatchObject({
      code: 'CONFLICT',
    })
  })

  it('reports someone else’s connection as missing rather than forbidden', async () => {
    const state = graph()
    state.connections.push({ id: 'c9', requesterId: 'u3', addresseeId: 'u4', status: 'PENDING' })
    const client = fakeClient(state)

    await expect(acceptConnection(actor, 'c9', client)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})
