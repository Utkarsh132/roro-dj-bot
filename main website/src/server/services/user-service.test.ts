import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@/lib/auth'
import type { DbClient } from '@/lib/db'

vi.mock('./search-service', () => ({ indexEntity: vi.fn(async () => undefined) }))

const { HANDLE_CHANGE_LIMIT, changeHandle, getPublicProfile, listSessions, revokeSession } =
  await import('./user-service')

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

/* eslint-disable @typescript-eslint/no-explicit-any */
interface FakeState {
  users: any[]
  reserved?: string[]
  history: Array<{ userId: string; oldHandle: string; newHandle: string; releasedAt: Date }>
  recentChangeCount?: number
}

function fakeClient(state: FakeState) {
  const calls: { userFindFirstWhere?: any; updates: any[] } = { updates: [] }

  const client = {
    reservedHandle: {
      findUnique: async ({ where }: any) =>
        state.reserved?.includes(where.handle) ? { handle: where.handle } : null,
    },
    handleHistory: {
      findFirst: async ({ where }: any) =>
        state.history.find(
          (row) =>
            row.oldHandle === where.oldHandle &&
            row.releasedAt.getTime() > where.releasedAt.gt.getTime() &&
            (!where.userId?.not || row.userId !== where.userId.not),
        ) ?? null,
      count: async () => state.recentChangeCount ?? 0,
      create: async ({ data }: any) => {
        state.history.push(data)
        return data
      },
    },
    user: {
      // Copies, like a real query: the service must not be reading a live row.
      findUnique: async ({ where }: any) => {
        const user = state.users.find((row) => row.id === where.id)
        return user ? { ...user } : null
      },
      findFirst: async ({ where }: any) => {
        calls.userFindFirstWhere = where
        const excluded = where.id?.not
        const wantedHandle = where.OR?.[0]?.handle ?? where.handle
        const wantedConfusable = where.OR?.[1]?.handleConfusable
        return (
          state.users.find(
            (user) =>
              user.id !== excluded &&
              (user.handle === wantedHandle || user.handleConfusable === wantedConfusable),
          ) ?? null
        )
      },
      update: async ({ where, data }: any) => {
        calls.updates.push({ where, data })
        const user = state.users.find((row) => row.id === where.id)
        Object.assign(user, data)
        return user
      },
    },
    session: {
      findMany: async () => [
        {
          id: 'session-1',
          userAgent: 'Firefox',
          createdAt: new Date(),
          lastUsedAt: new Date(),
          expiresAt: new Date(Date.now() + 1_000),
        },
        {
          id: 'session-2',
          userAgent: 'iPhone',
          createdAt: new Date(),
          lastUsedAt: new Date(),
          expiresAt: new Date(Date.now() + 1_000),
        },
      ],
      updateMany: async ({ where }: any) => ({ count: where.id === 'session-2' && where.userId === 'u1' ? 1 : 0 }),
    },
  }

  return { client: client as unknown as DbClient, calls, state }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

function baseState(): FakeState {
  return {
    users: [{ id: 'u1', handle: 'novasound', handleConfusable: 'novasound', deletedAt: null }],
    history: [],
  }
}

describe('changeHandle', () => {
  it('refuses a handle that collides confusably with another account', async () => {
    const state = baseState()
    state.users.push({ id: 'u2', handle: 'darkmatter', handleConfusable: 'darkmatter', deletedAt: null })
    const { client } = fakeClient(state)

    await expect(changeHandle(actor, 'd4rkmatter', client)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(state.history).toHaveLength(0)
  })

  it('refuses a reserved handle', async () => {
    const { client } = fakeClient({ ...baseState(), reserved: [] })
    await expect(changeHandle(actor, 'admin', client)).rejects.toMatchObject({ code: 'CONFLICT' })
  })

  it('writes the old handle to history in the same change', async () => {
    const state = baseState()
    const { client, calls } = fakeClient(state)

    const result = await changeHandle(actor, 'Nova.Sound.Two', client)

    expect(result.oldHandle).toBe('novasound')
    expect(result.user.handle).toBe('novasoundtwo')
    expect(result.user.handleDisplay).toBe('Nova.Sound.Two')
    expect(state.history).toEqual([
      expect.objectContaining({ userId: 'u1', oldHandle: 'novasound', newHandle: 'novasoundtwo' }),
    ])
    expect(calls.updates).toHaveLength(1)
  })

  it('refuses once the change allowance for the window is used up', async () => {
    const state = { ...baseState(), recentChangeCount: HANDLE_CHANGE_LIMIT }
    const { client } = fakeClient(state)
    await expect(changeHandle(actor, 'anotherhandle', client)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(state.history).toHaveLength(0)
  })

  it('refuses a no-op change', async () => {
    const { client } = fakeClient(baseState())
    await expect(changeHandle(actor, 'novasound', client)).rejects.toMatchObject({ code: 'CONFLICT' })
  })
})

describe('getPublicProfile', () => {
  it('asks the database to exclude blocks in both directions', async () => {
    const { client, calls } = fakeClient(baseState())
    await getPublicProfile(actor, 'someone-else', client).catch(() => undefined)

    expect(calls.userFindFirstWhere.blocksMade).toEqual({ none: { blockedId: 'u1' } })
    expect(calls.userFindFirstWhere.blocksReceived).toEqual({ none: { blockerId: 'u1' } })
    expect(calls.userFindFirstWhere.deletedAt).toBeNull()
  })

  it('does not filter by block for an anonymous viewer', async () => {
    const { client, calls } = fakeClient(baseState())
    await getPublicProfile(null, 'novasound', client).catch(() => undefined)
    expect(calls.userFindFirstWhere.blocksMade).toBeUndefined()
  })

  it('reports a hidden profile as missing rather than forbidden', async () => {
    const state = baseState()
    state.users = []
    const { client } = fakeClient(state)
    await expect(getPublicProfile(actor, 'ghost', client)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('hides a suspended account from everyone but staff and its owner', async () => {
    const state = baseState()
    state.users = [
      {
        id: 'u2',
        handle: 'suspended',
        handleConfusable: 'suspended',
        status: 'SUSPENDED',
        deletedAt: null,
        badges: [],
        profile: null,
      },
    ]
    const { client } = fakeClient(state)
    await expect(getPublicProfile(actor, 'suspended', client)).rejects.toMatchObject({ code: 'NOT_FOUND' })

    const staff: SessionUser = { ...actor, id: 'staff-1', staffRole: 'MODERATOR' }
    const seen = await getPublicProfile(staff, 'suspended', client)
    expect(seen.status).toBe('SUSPENDED')
  })
})

describe('sessions', () => {
  it('never returns the stored ip hash', async () => {
    const { client } = fakeClient(baseState())
    const sessions = await listSessions(actor, 'session-1', client)
    expect(sessions.map((session) => session.isCurrent)).toEqual([true, false])
    expect(Object.keys(sessions[0])).not.toContain('ipHash')
  })

  it('scopes revocation to the actor and reports a foreign id as missing', async () => {
    const { client } = fakeClient(baseState())
    await expect(revokeSession(actor, 'session-2', client)).resolves.toBeUndefined()
    await expect(revokeSession(actor, 'someone-elses', client)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})
