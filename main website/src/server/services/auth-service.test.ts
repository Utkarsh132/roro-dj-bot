import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DbClient } from '@/lib/db'
import { isAppError } from '@/lib/errors'

// createSession and destroySession need a request scope (cookies); the tests
// care about what happens before and after them, not about the cookie jar.
vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>()
  return {
    ...actual,
    issueSession: vi.fn(async () => ({ token: 'token', sessionId: 'session-1', csrfSecret: 'csrf' })),
    setSessionCookies: vi.fn(async () => undefined),
    destroySession: vi.fn(async () => undefined),
  }
})

// Counting password verifications is how the timing-oracle test observes that
// the unknown-account path still spends the scrypt work.
vi.mock('@/lib/crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/crypto')>()
  return { ...actual, verifyPassword: vi.fn(actual.verifyPassword) }
})

vi.mock('./email-service', () => ({
  sendTemplatedEmail: vi.fn(async () => ({ outcome: 'QUEUED', emailMessageId: 'email-1' })),
}))
vi.mock('./search-service', () => ({ indexEntity: vi.fn(async () => undefined) }))
vi.mock('@/lib/badges', () => ({ syncBadges: vi.fn(async () => undefined) }))

const { verifyPassword } = await import('@/lib/crypto')
const { hashPassword } = await import('@/lib/crypto')
const { checkHandleAvailability, signIn, signUp } = await import('./auth-service')

interface FakeUser {
  id: string
  handle: string
  handleConfusable: string
  emailNormalized?: string
  passwordHash?: string
  status?: string
  statusReason?: string | null
  deletedAt?: Date | null
}

interface FakeOptions {
  users?: FakeUser[]
  reserved?: string[]
  history?: Array<{ userId: string; oldHandle: string; releasedAt: Date }>
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function fakeClient(options: FakeOptions = {}) {
  const users = options.users ?? []
  const created: any[] = []

  const client = {
    reservedHandle: {
      findUnique: async ({ where }: any) =>
        options.reserved?.includes(where.handle) ? { handle: where.handle } : null,
    },
    handleHistory: {
      findFirst: async ({ where }: any) =>
        options.history?.find(
          (row) =>
            row.oldHandle === where.oldHandle &&
            row.releasedAt.getTime() > where.releasedAt.gt.getTime() &&
            (!where.userId?.not || row.userId !== where.userId.not),
        ) ?? null,
    },
    user: {
      findFirst: async ({ where }: any) => {
        const excluded = where.id?.not
        const wantedHandle = where.OR?.[0]?.handle
        const wantedConfusable = where.OR?.[1]?.handleConfusable
        return (
          users.find(
            (user) =>
              user.id !== excluded &&
              (user.handle === wantedHandle || user.handleConfusable === wantedConfusable),
          ) ?? null
        )
      },
      findUnique: async ({ where }: any) =>
        users.find((user) => user.emailNormalized === where.emailNormalized || user.id === where.id) ?? null,
      create: async ({ data }: any) => {
        const row = { id: `user-${created.length + 1}`, ...data }
        created.push(row)
        return row
      },
      update: async ({ data }: any) => ({ ...users[0], ...data }),
      updateMany: async ({ where, data }: any) => {
        const row = users.find(u => u.id === where.id && u.passwordHash === where.passwordHash && !u.deletedAt && !where.status.notIn.includes(u.status))
        if (!row) return { count: 0 }
        Object.assign(row, data)
        return { count: 1 }
      },
    },
    emailToken: {
      updateMany: async () => ({ count: 0 }),
      create: async ({ data }: any) => ({ id: 'token-1', ...data }),
    },
    session: { updateMany: async () => ({ count: 0 }) },
  }

  return { client: client as unknown as DbClient, created }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

describe('checkHandleAvailability', () => {
  it('refuses a handle that is only confusably different from an existing one', async () => {
    const { client } = fakeClient({
      users: [{ id: 'u1', handle: 'novasound', handleConfusable: 'novasound' }],
    })
    const result = await checkHandleAvailability('n0vas0und', null, client)
    expect(result.ok).toBe(false)
    expect(result.rejection).toBe('CONFUSABLE')
  })

  it('gives the same message for taken and confusable, so neither identifies an account', async () => {
    const { client } = fakeClient({
      users: [{ id: 'u1', handle: 'novasound', handleConfusable: 'novasound' }],
    })
    const taken = await checkHandleAvailability('novasound', null, client)
    const confusable = await checkHandleAvailability('n0va_s0und', null, client)
    expect(taken.message).toBe(confusable.message)
  })

  it('refuses a reserved route word before it reaches the database', async () => {
    const { client } = fakeClient()
    const result = await checkHandleAvailability('settings', null, client)
    expect(result.rejection).toBe('RESERVED')
  })

  it('refuses a handle reserved in the database', async () => {
    const { client } = fakeClient({ reserved: ['rorolabs'] })
    expect((await checkHandleAvailability('rorolabs', null, client)).rejection).toBe('RESERVED')
  })

  it('refuses a handle another account released recently', async () => {
    const { client } = fakeClient({
      history: [{ userId: 'u9', oldHandle: 'novasound', releasedAt: new Date('2026-08-01T00:00:00Z') }],
    })
    const result = await checkHandleAvailability(
      'novasound',
      null,
      client,
      new Date('2026-08-12T00:00:00Z'),
    )
    expect(result.rejection).toBe('RECENTLY_RELEASED')
  })

  it('lets the previous owner take their own handle back', async () => {
    const { client } = fakeClient({
      history: [{ userId: 'u9', oldHandle: 'novasound', releasedAt: new Date('2026-08-01T00:00:00Z') }],
    })
    const result = await checkHandleAvailability(
      'novasound',
      'u9',
      client,
      new Date('2026-08-12T00:00:00Z'),
    )
    expect(result.ok).toBe(true)
  })

  it('accepts a free handle and reports both stored forms', async () => {
    const { client } = fakeClient()
    const result = await checkHandleAvailability('@Nova.Sound', null, client)
    expect(result.ok).toBe(true)
    expect(result.normalized).toBe('novasound')
    expect(result.display).toBe('Nova.Sound')
  })
})

describe('signUp', () => {
  it('refuses a confusable impersonation attempt', async () => {
    const { client, created } = fakeClient({
      users: [{ id: 'u1', handle: 'novasound', handleConfusable: 'novasound' }],
    })
    await expect(
      signUp(
        { email: 'me@example.com', password: 'a-long-enough-password', handle: 'n0vas0und', displayName: 'Nova' },
        client,
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(created).toHaveLength(0)
  })

  it('creates the user, profile and notification preferences in one write', async () => {
    const { client, created } = fakeClient()
    await signUp(
      { email: ' Nova@Example.COM ', password: 'a-long-enough-password', handle: 'novasound', displayName: 'Nova' },
      client,
    )
    expect(created).toHaveLength(1)
    const [row] = created
    expect(row.emailNormalized).toBe('nova@example.com')
    // Accounts start usable. Verification mail is still sent and still flips
    // the badge, but it gates nothing — signIn has never rejected an unverified
    // account, so PENDING_VERIFICATION only ever produced a signup screen
    // telling people about a barrier that did not exist.
    expect(row.status).toBe('ACTIVE')
    expect(row.handleConfusable).toBe('novasound')
    expect(row.profile.create).toEqual({})
    expect(row.notificationPrefs.create).toHaveLength(7)
    // Only the hash is ever persisted.
    expect(row.passwordHash.startsWith('scrypt$')).toBe(true)
    expect(JSON.stringify(row)).not.toContain('a-long-enough-password')
  })

  it('writes the enrolment profile alongside the account', async () => {
    const { client, created } = fakeClient()
    await signUp(
      {
        email: 'nova@example.com',
        password: 'a-long-enough-password',
        handle: 'novasound',
        displayName: 'Nova',
        role: 'PRODUCER',
        profile: {
          tagline: '  Dub techno, mostly  ',
          city: 'Berlin',
          genres: ['Techno', ' Dub '],
          availability: 'LIMITED',
          responseTimeHours: 24,
        },
      },
      client,
    )
    const [row] = created
    expect(row.profile.create).toEqual({
      tagline: 'Dub techno, mostly',
      city: 'Berlin',
      genres: ['Techno', 'Dub'],
      availability: 'LIMITED',
      responseTimeHours: 24,
    })
  })

  it('omits blank fields rather than storing empty strings', async () => {
    // An untouched wizard field must stay unset. Writing '' would turn "not
    // answered" into "answered with nothing", which renders as a deliberately
    // blank tagline and cannot be told apart from the real thing later.
    const { client, created } = fakeClient()
    await signUp(
      {
        email: 'nova@example.com',
        password: 'a-long-enough-password',
        handle: 'novasound',
        displayName: 'Nova',
        profile: { tagline: '   ', bio: '', city: 'Berlin', genres: [], languages: ['  '] },
      },
      client,
    )
    expect(created[0].profile.create).toEqual({ city: 'Berlin' })
  })
})

describe('signIn', () => {
  beforeEach(() => {
    vi.mocked(verifyPassword).mockClear()
  })

  async function clientWithAccount() {
    const passwordHash = await hashPassword('correct-horse-battery')
    return fakeClient({
      users: [
        {
          id: 'u1',
          handle: 'novasound',
          handleConfusable: 'novasound',
          emailNormalized: 'nova@example.com',
          passwordHash,
          status: 'ACTIVE',
          deletedAt: null,
        },
      ],
    }).client
  }

  it('answers identically for an unknown address and a wrong password', async () => {
    const known = await clientWithAccount()
    const unknown = fakeClient().client

    const wrongPassword = await signIn(
      { email: 'nova@example.com', password: 'not-the-password' },
      known,
    ).catch((error: unknown) => error)
    const noAccount = await signIn(
      { email: 'nobody@example.com', password: 'not-the-password' },
      unknown,
    ).catch((error: unknown) => error)

    expect(isAppError(wrongPassword) && isAppError(noAccount)).toBe(true)
    expect((wrongPassword as Error).message).toBe((noAccount as Error).message)
    expect((wrongPassword as { code: string }).code).toBe((noAccount as { code: string }).code)
  })

  it('still verifies a password when no account exists, so timing does not answer either', async () => {
    const unknown = fakeClient().client
    await expect(
      signIn({ email: 'nobody@example.com', password: 'not-the-password' }, unknown),
    ).rejects.toBeTruthy()
    expect(vi.mocked(verifyPassword)).toHaveBeenCalledTimes(1)
  })

  it('signs in a valid account', async () => {
    const result = await signIn(
      { email: 'nova@example.com', password: 'correct-horse-battery' },
      await clientWithAccount(),
    )
    expect(result.user.handle).toBe('novasound')
    expect(result.sessionId).toBe('session-1')
  })

  it('refuses a suspended account only after the password verified', async () => {
    const passwordHash = await hashPassword('correct-horse-battery')
    const { client } = fakeClient({
      users: [
        {
          id: 'u1',
          handle: 'novasound',
          handleConfusable: 'novasound',
          emailNormalized: 'nova@example.com',
          passwordHash,
          status: 'SUSPENDED',
          statusReason: 'Repeated copyright claims',
          deletedAt: null,
        },
      ],
    })

    // Wrong password on a suspended account reveals nothing about the suspension.
    await expect(
      signIn({ email: 'nova@example.com', password: 'wrong-password-here' }, client),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })

    await expect(
      signIn({ email: 'nova@example.com', password: 'correct-horse-battery' }, client),
    ).rejects.toMatchObject({ code: 'ACCOUNT_RESTRICTED' })
  })
})
