import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@/lib/auth'
import type { DbClient } from '@/lib/db'

vi.mock('./notification-service', () => ({ notify: vi.fn(async () => null) }))
vi.mock('./search-service', () => ({ indexEntity: vi.fn(async () => undefined) }))

const { notify } = await import('./notification-service')
const {
  canTransitionReport,
  listReports,
  reportContent,
  reviewReport,
  takeAction,
} = await import('./moderation-service')

const member: SessionUser = {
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
const moderator: SessionUser = { ...member, id: 'mod-1', handle: 'moderator', staffRole: 'MODERATOR' }

/* eslint-disable @typescript-eslint/no-explicit-any */
function fakeClient(fixtures: { report?: any; user?: any; post?: any } = {}) {
  const state = {
    audits: [] as any[],
    actions: [] as any[],
    reports: [] as any[],
    userUpdates: [] as any[],
    postUpdates: [] as any[],
    sessionUpdates: [] as any[],
    user: fixtures.user ?? { status: 'ACTIVE', statusReason: null, suspendedAt: null },
    post: fixtures.post ?? { isHidden: false, deletedAt: null },
  }

  const client = {
    user: {
      count: async () => 1,
      findUnique: async () => ({ ...state.user, producerId: 'u1', authorId: 'u1' }),
      update: async ({ where, data }: any) => {
        state.userUpdates.push({ where, data })
        state.user = { ...state.user, ...data }
        return state.user
      },
    },
    post: {
      count: async () => 1,
      findUnique: async () => ({ ...state.post, authorId: 'u9' }),
      update: async ({ where, data }: any) => {
        state.postUpdates.push({ where, data })
        state.post = { ...state.post, ...data }
        return state.post
      },
    },
    comment: { count: async () => 1, findUnique: async () => ({ isHidden: false, authorId: 'u9' }) },
    track: { count: async () => 1, findUnique: async () => ({ status: 'PUBLISHED', producerId: 'u9' }) },
    message: { count: async () => 1, findUnique: async () => ({ id: 'm1', senderId: 'u9' }) },
    service: { count: async () => 1, findUnique: async () => ({ status: 'ACTIVE', providerId: 'u9' }) },
    session: {
      updateMany: async ({ where }: any) => {
        state.sessionUpdates.push(where)
        return { count: 2 }
      },
    },
    moderationReport: {
      findFirst: async () => null,
      findUnique: async () => fixtures.report ?? null,
      findMany: async () => [],
      create: async ({ data }: any) => {
        const row = { id: `r${state.reports.length + 1}`, status: 'OPEN', ...data }
        state.reports.push(row)
        return row
      },
      update: async ({ where, data }: any) => ({ ...fixtures.report, ...data, id: where.id }),
    },
    moderationAction: {
      create: async ({ data }: any) => {
        const row = { id: `a${state.actions.length + 1}`, ...data }
        state.actions.push(row)
        return row
      },
      findMany: async () => [],
    },
    auditLog: {
      create: async ({ data }: any) => {
        state.audits.push(data)
        return data
      },
    },
  }

  return { client: client as unknown as DbClient, state }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

describe('staff-only surface', () => {
  it('refuses every moderation entry point to a non-staff caller', async () => {
    const { client, state } = fakeClient({ report: { id: 'r1', status: 'OPEN' } })

    await expect(listReports(member, {}, client)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(
      reviewReport(member, 'r1', { status: 'DISMISSED', reason: 'Not a violation' }, client),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(
      takeAction(
        member,
        { action: 'ACCOUNT_SUSPENDED', subject: 'USER', subjectId: 'u9', reason: 'Spamming' },
        client,
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })

    expect(state.actions).toHaveLength(0)
    expect(state.audits).toHaveLength(0)
    expect(state.userUpdates).toHaveLength(0)
  })

  it('refuses an anonymous caller too', async () => {
    const { client } = fakeClient()
    await expect(listReports(null, {}, client)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('lets a moderator read the queue', async () => {
    const { client } = fakeClient()
    await expect(listReports(moderator, {}, client)).resolves.toEqual({ items: [], nextCursor: null })
  })
})

describe('reportContent', () => {
  it('records a report from an ordinary member', async () => {
    const { client, state } = fakeClient()
    const report = await reportContent(
      member,
      { subject: 'POST', subjectId: 'p1', reason: 'HARASSMENT', details: 'Targeted abuse' },
      client,
    )
    expect(report.subjectId).toBe('p1')
    expect(state.reports).toHaveLength(1)
  })
})

describe('takeAction', () => {
  it('requires a reason', async () => {
    const { client, state } = fakeClient()
    await expect(
      takeAction(
        moderator,
        { action: 'ACCOUNT_SUSPENDED', subject: 'USER', subjectId: 'u9', reason: '   ' },
        client,
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(state.actions).toHaveLength(0)
    expect(state.userUpdates).toHaveLength(0)
  })

  it('refuses an action that does not apply to the subject', async () => {
    const { client } = fakeClient()
    await expect(
      takeAction(
        moderator,
        { action: 'TRACK_TAKEN_DOWN', subject: 'POST', subjectId: 'p1', reason: 'Wrong subject' },
        client,
      ),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  })

  it('suspends an account, revokes its sessions and records both trails', async () => {
    const { client, state } = fakeClient()
    const result = await takeAction(
      moderator,
      {
        action: 'ACCOUNT_SUSPENDED',
        subject: 'USER',
        subjectId: 'u9',
        reason: 'Repeated copyright infringement',
      },
      client,
    )

    expect(state.user.status).toBe('SUSPENDED')
    expect(state.sessionUpdates[0]).toMatchObject({ userId: 'u9', revokedAt: null })
    expect(result.sessionsRevoked).toBe(2)

    expect(state.actions[0]).toMatchObject({
      action: 'ACCOUNT_SUSPENDED',
      actorId: 'mod-1',
      targetUserId: 'u9',
      reason: 'Repeated copyright infringement',
    })
    expect(state.audits[0]).toMatchObject({
      action: 'moderation.account_suspended',
      actorId: 'mod-1',
      actorRole: 'MODERATOR',
      subjectType: 'USER',
      subjectId: 'u9',
      reason: 'Repeated copyright infringement',
    })
    expect(state.audits[0].before).toMatchObject({ status: 'ACTIVE' })
    expect(state.audits[0].after).toMatchObject({ status: 'SUSPENDED' })
  })

  it('tells the account holder what happened to them', async () => {
    const { client } = fakeClient()
    vi.mocked(notify).mockClear()
    await takeAction(
      moderator,
      { action: 'CONTENT_RESTRICTED', subject: 'POST', subjectId: 'p1', reason: 'Hate speech' },
      client,
    )
    expect(vi.mocked(notify)).toHaveBeenCalledWith(
      'u9',
      expect.objectContaining({ group: 'SUPPORT', body: 'Hate speech' }),
    )
  })

  it('hides and restores a post without deleting it', async () => {
    const { client, state } = fakeClient()
    await takeAction(
      moderator,
      { action: 'CONTENT_RESTRICTED', subject: 'POST', subjectId: 'p1', reason: 'Under review' },
      client,
    )
    expect(state.post.isHidden).toBe(true)

    await takeAction(
      moderator,
      { action: 'CONTENT_RESTORED', subject: 'POST', subjectId: 'p1', reason: 'Report dismissed' },
      client,
    )
    expect(state.post.isHidden).toBe(false)
    expect(state.post.deletedAt).toBeNull()
  })

  it('writes a note without changing anything', async () => {
    const { client, state } = fakeClient()
    await takeAction(
      moderator,
      { action: 'NOTE_ADDED', subject: 'USER', subjectId: 'u9', reason: 'Watching this account' },
      client,
    )
    expect(state.userUpdates).toHaveLength(0)
    expect(state.actions).toHaveLength(1)
    expect(state.audits).toHaveLength(1)
  })
})

describe('report review', () => {
  it('only allows sensible status moves', () => {
    expect(canTransitionReport('OPEN', 'REVIEWING')).toBe(true)
    expect(canTransitionReport('REVIEWING', 'ACTIONED')).toBe(true)
    expect(canTransitionReport('ACTIONED', 'OPEN')).toBe(false)
    expect(canTransitionReport('ACTIONED', 'DISMISSED')).toBe(false)
  })

  it('requires a reason to close a report and audits the move', async () => {
    const { client, state } = fakeClient({ report: { id: 'r1', status: 'OPEN' } })

    await expect(
      reviewReport(moderator, 'r1', { status: 'DISMISSED', reason: '' }, client),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })

    await reviewReport(moderator, 'r1', { status: 'DISMISSED', reason: 'No violation found' }, client)
    expect(state.audits[0]).toMatchObject({
      action: 'moderation.report.dismissed',
      reason: 'No violation found',
    })
  })

  it('refuses to reopen a report that was already actioned', async () => {
    const { client } = fakeClient({ report: { id: 'r1', status: 'ACTIONED' } })
    await expect(
      reviewReport(moderator, 'r1', { status: 'OPEN', reason: 'Changed my mind' }, client),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  })
})
