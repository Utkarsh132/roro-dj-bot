import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@/lib/auth'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/db', () => ({ db: {}, Prisma: { DbNull: 'DbNull', JsonNull: 'JsonNull' } }))
vi.mock('@/lib/rate-limit', () => ({ enforceRateLimit: vi.fn(async () => undefined) }))
vi.mock('@/lib/realtime', () => ({
  channels: { user: (id: string) => `user:${id}`, conversation: (id: string) => `conversation:${id}` },
  publish: vi.fn(async () => undefined),
}))
vi.mock('./notification-service', () => ({ notify: vi.fn(async () => null) }))
vi.mock('./audit-service', () => ({ recordAudit: vi.fn(async () => ({ id: 'audit-1' })) }))
vi.mock('./auth-service', () => ({
  withTransaction: async (client: FakeDb, fn: (tx: FakeDb) => Promise<unknown>) =>
    client.$transaction(fn),
}))

import { publish } from '@/lib/realtime'
import { recordAudit } from './audit-service'
import { notify } from './notification-service'
import {
  acceptOffer,
  counterOffer,
  declineOffer,
  expireOffers,
  sendCustomOffer,
  withdrawOffer,
  type CustomOfferInput,
} from './offer-service'

// ---------------------------------------------------------------------------
// In-memory Prisma stand-in.
//
// `where` clauses are evaluated for real, including relation predicates, because
// the properties under test — "only the recipient can accept", "acceptance
// cannot be replayed" — are expressed entirely as query predicates. A mock that
// ignored `where` would report success for a service that had no rules at all.
// ---------------------------------------------------------------------------

// The fake Prisma client stores rows of every model shape and compares them
// against arbitrary `where` clauses. `unknown` would force a cast at every
// access and obscure the matching logic this mock exists to exercise.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>
type Where = Record<string, any>

const OPERATORS = new Set(['in', 'notIn', 'not', 'gt', 'gte', 'lt', 'lte', 'equals'])

function isOperatorObject(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    !(value instanceof Date) &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => OPERATORS.has(key))
  )
}

function compare(actual: unknown, expected: unknown): boolean {
  if (expected instanceof Date && actual instanceof Date) {
    return actual.getTime() === expected.getTime()
  }
  if (expected === null) return actual === null || actual === undefined
  return actual === expected
}

function time(value: unknown): number {
  return value instanceof Date ? value.getTime() : Number(value)
}

function matchesOperator(actual: unknown, filter: Record<string, unknown>): boolean {
  for (const [op, expected] of Object.entries(filter)) {
    switch (op) {
      case 'equals':
        if (!compare(actual, expected)) return false
        break
      case 'in':
        if (!(expected as unknown[]).some((value) => compare(actual, value))) return false
        break
      case 'notIn':
        if ((expected as unknown[]).some((value) => compare(actual, value))) return false
        break
      case 'not':
        if (compare(actual, expected)) return false
        break
      case 'gt':
        if (!(time(actual) > time(expected))) return false
        break
      case 'gte':
        if (!(time(actual) >= time(expected))) return false
        break
      case 'lt':
        if (!(time(actual) < time(expected))) return false
        break
      case 'lte':
        if (!(time(actual) <= time(expected))) return false
        break
    }
  }
  return true
}

function relatedModel(model: string, key: string): string {
  const map: Record<string, string> = {
    members: model === 'conversation' ? 'conversationMember' : 'projectMember',
    messages: 'message',
    attachments: 'messageAttachment',
    milestones: 'milestone',
    conversation: 'conversation',
  }
  return map[key] ?? key
}

function scalars(data: Row): Row {
  const out: Row = {}
  for (const [key, value] of Object.entries(data)) {
    if (value && typeof value === 'object' && !(value instanceof Date) && !Array.isArray(value)) {
      if ('create' in value || 'connect' in value) continue
    }
    out[key] = value
  }
  return out
}

function applyData(row: Row, data: Row): Row {
  const out: Row = {}
  for (const [key, value] of Object.entries(data)) {
    if (value && typeof value === 'object' && !(value instanceof Date) && 'increment' in value) {
      out[key] = (row[key] ?? 0) + (value as Row).increment
      continue
    }
    out[key] = value
  }
  return out
}

class FakeDb {
  readonly store: Record<string, Row[]> = {
    conversation: [],
    conversationMember: [],
    message: [],
    messageAttachment: [],
    customOffer: [],
    project: [],
    projectMember: [],
    milestone: [],
    asset: [],
  }

  transactionCount = 0
  private depth = 0
  readonly writes: Array<{ model: string; op: string; depth: number }> = []
  private nextId = 1

  id(prefix: string): string {
    this.nextId += 1
    return `${prefix}-${this.nextId}`
  }

  private relations(model: string, row: Row): Record<string, Row[] | Row | null> {
    switch (model) {
      case 'conversation':
        return {
          members: this.store.conversationMember.filter((m) => m.conversationId === row.id),
          messages: this.store.message.filter((m) => m.conversationId === row.id),
          project: this.store.project.find((p) => p.conversationId === row.id) ?? null,
        }
      case 'message':
        return {
          conversation: this.store.conversation.find((c) => c.id === row.conversationId) ?? null,
          attachments: this.store.messageAttachment.filter((a) => a.messageId === row.id),
        }
      case 'customOffer':
        return {
          conversation: this.store.conversation.find((c) => c.id === row.conversationId) ?? null,
        }
      case 'project':
        return {
          members: this.store.projectMember.filter((m) => m.projectId === row.id),
          milestones: this.store.milestone.filter((m) => m.projectId === row.id),
        }
      default:
        return {}
    }
  }

  matches(model: string, row: Row, where: Where | undefined): boolean {
    if (!where) return true

    for (const [key, condition] of Object.entries(where)) {
      if (condition === undefined) continue

      if (key === 'OR') {
        if (!(condition as Where[]).some((clause) => this.matches(model, row, clause))) return false
        continue
      }
      if (key === 'AND') {
        if (!(condition as Where[]).every((clause) => this.matches(model, row, clause))) return false
        continue
      }

      const relation = this.relations(model, row)[key]
      if (relation !== undefined) {
        const clause = condition as Where
        if (Array.isArray(relation)) {
          const child = relatedModel(model, key)
          if ('some' in clause && !relation.some((entry) => this.matches(child, entry, clause.some)))
            return false
          if ('none' in clause && relation.some((entry) => this.matches(child, entry, clause.none)))
            return false
          continue
        }
        if (relation === null) return false
        if (!this.matches(relatedModel(model, key), relation, clause)) return false
        continue
      }

      const actual = row[key]
      if (isOperatorObject(condition)) {
        if (!matchesOperator(actual, condition as Record<string, unknown>)) return false
        continue
      }
      if (!compare(actual, condition)) return false
    }

    return true
  }

  private hydrate(model: string, row: Row, selection: Where | undefined): Row {
    const hydrated: Row = { ...row }
    if (!selection) return hydrated
    const relations = this.relations(model, row)
    for (const key of Object.keys(selection)) {
      if (relations[key] !== undefined) {
        const value = relations[key]
        hydrated[key] = Array.isArray(value) ? value.map((entry) => ({ ...entry })) : value
      }
    }
    return hydrated
  }

  private record(model: string, op: string): void {
    this.writes.push({ model, op, depth: this.depth })
  }

  model(name: string) {
    const rows = () => this.store[name]!
    const find = (where: Where | undefined) => rows().find((row) => this.matches(name, row, where))

    const create = async (args: Row) => {
      this.record(name, 'create')
      const { data } = args
      const row: Row = { id: data.id ?? this.id(name), createdAt: new Date(), ...scalars(data) }
      rows().push(row)
      for (const [key, value] of Object.entries(data)) {
        if (value && typeof value === 'object' && 'create' in (value as Row)) {
          const children = (value as Row).create
          const list = Array.isArray(children) ? children : [children]
          const childModel = relatedModel(name, key)
          for (const child of list) {
            this.store[childModel]!.push({
              id: this.id(childModel),
              [`${name}Id`]: row.id,
              ...scalars(child),
            })
          }
        }
      }
      return this.hydrate(name, row, args.select ?? args.include)
    }

    return {
      create,
      createMany: async (args: Row) => {
        this.record(name, 'createMany')
        for (const data of args.data as Row[]) {
          rows().push({ id: this.id(name), createdAt: new Date(), ...scalars(data) })
        }
        return { count: (args.data as Row[]).length }
      },
      findFirst: async (args: Row = {}) => {
        const found = find(args.where)
        return found ? this.hydrate(name, found, args.select ?? args.include) : null
      },
      findUnique: async (args: Row) => {
        const found = find(args.where)
        return found ? this.hydrate(name, found, args.select ?? args.include) : null
      },
      findUniqueOrThrow: async (args: Row) => {
        const found = find(args.where)
        if (!found) throw new Error(`No ${name} row found`)
        return this.hydrate(name, found, args.select ?? args.include)
      },
      findMany: async (args: Row = {}) => {
        let found = rows().filter((row) => this.matches(name, row, args.where))
        const orderBy = Array.isArray(args.orderBy) ? args.orderBy[0] : args.orderBy
        if (orderBy) {
          const [field, direction] = Object.entries(orderBy)[0] as [string, string]
          found = [...found].sort((a, b) => {
            const left = time(a[field]) || a[field]
            const right = time(b[field]) || b[field]
            const delta = left < right ? -1 : left > right ? 1 : 0
            return direction === 'desc' ? -delta : delta
          })
        }
        if (args.take) found = found.slice(0, Math.abs(args.take))
        return found.map((row) => this.hydrate(name, row, args.select ?? args.include))
      },
      count: async (args: Row = {}) =>
        rows().filter((row) => this.matches(name, row, args.where)).length,
      update: async (args: Row) => {
        this.record(name, 'update')
        const row = find(args.where)
        if (!row) throw new Error(`No ${name} row matched update`)
        Object.assign(row, applyData(row, args.data))
        return { ...row }
      },
      updateMany: async (args: Row) => {
        this.record(name, 'updateMany')
        const matched = rows().filter((row) => this.matches(name, row, args.where))
        for (const row of matched) Object.assign(row, applyData(row, args.data))
        return { count: matched.length }
      },
      deleteMany: async (args: Row = {}) => {
        this.record(name, 'deleteMany')
        const kept = rows().filter((row) => !this.matches(name, row, args.where))
        const removed = rows().length - kept.length
        this.store[name] = kept
        return { count: removed }
      },
    }
  }

  get conversation() {
    return this.model('conversation')
  }
  get conversationMember() {
    return this.model('conversationMember')
  }
  get message() {
    return this.model('message')
  }
  get customOffer() {
    return this.model('customOffer')
  }
  get project() {
    return this.model('project')
  }
  get milestone() {
    return this.model('milestone')
  }
  get asset() {
    return this.model('asset')
  }

  async $transaction<T>(fn: (tx: FakeDb) => Promise<T>): Promise<T> {
    this.transactionCount += 1
    this.depth += 1
    try {
      return await fn(this)
    } finally {
      this.depth -= 1
    }
  }
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function user(id: string): SessionUser {
  return {
    id,
    email: `${id}@example.test`,
    emailVerifiedAt: new Date(),
    handle: id,
    handleDisplay: id,
    displayName: id,
    role: 'PRODUCER',
    staffRole: null,
    status: 'ACTIVE',
  }
}

/** The provider quoting for work. */
const nia = user('nia')
/** The client who receives the quote. */
const theo = user('theo')
const mallory = user('mallory')

const DAY = 86_400_000

let fake: FakeDb

function seedConversation(memberIds = ['nia', 'theo'], id = 'conv-1'): string {
  fake.store.conversation.push({
    id,
    kind: 'DIRECT',
    subject: null,
    dedupeKey: [...memberIds].sort().join(':'),
    lastMessageAt: null,
    createdAt: new Date(),
  })
  for (const userId of memberIds) {
    fake.store.conversationMember.push({
      id: `member-${userId}`,
      conversationId: id,
      userId,
      unreadCount: 0,
      isArchived: false,
      isMuted: false,
      lastReadAt: null,
    })
  }
  return id
}

function offerInput(overrides: Partial<CustomOfferInput> = {}): CustomOfferInput {
  return {
    title: 'Mix and master, two tracks',
    description: 'Full mix, one master, stems included.',
    priceMinor: 90_000,
    currency: 'EUR',
    deliveryDays: 14,
    revisions: 2,
    expiresAt: new Date(Date.now() + 7 * DAY),
    ...overrides,
  }
}

/** Seed an offer directly, so acceptance tests do not depend on sending. */
function seedOffer(overrides: Partial<Row> = {}): string {
  const id = overrides.id ?? 'offer-1'
  fake.store.customOffer.push({
    id,
    conversationId: 'conv-1',
    senderId: 'nia',
    recipientId: 'theo',
    serviceId: null,
    title: 'Mix and master, two tracks',
    description: 'Full mix, one master, stems included.',
    priceMinor: 90_000,
    currency: 'EUR',
    deliveryDays: 14,
    revisions: 2,
    milestonePlan: null,
    licensingRequirements: null,
    status: 'SENT',
    expiresAt: new Date(Date.now() + 7 * DAY),
    respondedAt: null,
    counterOfferId: null,
    createdAt: new Date(),
    ...overrides,
  })
  return id as string
}

beforeEach(() => {
  vi.clearAllMocks()
  fake = new FakeDb()
})

const client = () => fake as unknown as never

// ---------------------------------------------------------------------------

describe('sendCustomOffer', () => {
  it('creates the offer and its offer message in one transaction', async () => {
    const conversationId = seedConversation()

    const { offer, message } = await sendCustomOffer(
      nia,
      conversationId,
      offerInput(),
      client(),
    )

    expect(offer.status).toBe('SENT')
    expect(offer.senderId).toBe('nia')
    expect(offer.recipientId).toBe('theo')
    expect(message.kind).toBe('OFFER')
    expect(message.offerId).toBe(offer.id)
    expect(fake.transactionCount).toBe(1)
    expect(fake.writes.every((write) => write.depth > 0)).toBe(true)

    expect(fake.store.conversationMember.find((m) => m.userId === 'theo')!.unreadCount).toBe(1)
    expect(vi.mocked(notify).mock.calls[0]![0]).toBe('theo')
  })

  it('refuses a non-participant', async () => {
    const conversationId = seedConversation()

    await expect(
      sendCustomOffer(mallory, conversationId, offerInput(), client()),
    ).rejects.toMatchObject({ status: 404 })
    expect(fake.store.customOffer).toHaveLength(0)
  })

  it('refuses a milestone plan that does not add up to the price', async () => {
    const conversationId = seedConversation()

    await expect(
      sendCustomOffer(
        nia,
        conversationId,
        offerInput({
          milestonePlan: [
            { title: 'Mix', amountMinor: 40_000 },
            { title: 'Master', amountMinor: 40_000 },
          ],
        }),
        client(),
      ),
    ).rejects.toMatchObject({ status: 400 })
    expect(fake.store.customOffer).toHaveLength(0)
  })

  it('refuses an offer that has already expired', async () => {
    const conversationId = seedConversation()

    await expect(
      sendCustomOffer(
        nia,
        conversationId,
        offerInput({ expiresAt: new Date(Date.now() - DAY) }),
        client(),
      ),
    ).rejects.toMatchObject({ status: 400 })
  })
})

describe('acceptOffer', () => {
  it('converts the offer into a project in one transaction', async () => {
    seedConversation()
    const offerId = seedOffer({
      milestonePlan: [
        { title: 'Rough mix', amountMinor: 30_000, dueInDays: 5 },
        { title: 'Final master', amountMinor: 60_000 },
      ],
    })

    const result = await acceptOffer(theo, offerId, client())

    expect(fake.transactionCount).toBe(1)
    expect(fake.writes.every((write) => write.depth > 0)).toBe(true)

    // The sender quoted the work, so the sender is the provider.
    expect(result.project.providerId).toBe('nia')
    expect(result.project.clientId).toBe('theo')
    expect(result.project.status).toBe('ACCEPTED')
    expect(result.project.budgetMinor).toBe(90_000)
    expect(result.project.revisionsAllowed).toBe(2)
    expect(result.project.offerId).toBe(offerId)
    expect(result.project.number).toMatch(/^ROR-P-\d{4}-[A-Z2-9]{8}$/)

    // The conversation is linked to the project it produced.
    expect(result.project.conversationId).toBe('conv-1')

    const members = fake.store.projectMember.filter((m) => m.projectId === result.project.id)
    expect(members.map((m) => m.userId).sort()).toEqual(['nia', 'theo'])
    expect(members.find((m) => m.userId === 'theo')!.role).toBe('CLIENT')

    expect(result.milestones.map((m) => [m.position, m.amountMinor])).toEqual([
      [1, 30_000],
      [2, 60_000],
    ])
    expect(result.milestones.every((m) => m.currency === 'EUR')).toBe(true)

    const stored = fake.store.customOffer[0]!
    expect(stored.status).toBe('ACCEPTED')
    expect(stored.respondedAt).toBeInstanceOf(Date)

    const system = fake.store.message.find((m) => m.kind === 'SYSTEM')
    expect(system?.body).toContain(result.project.number)

    expect(vi.mocked(recordAudit)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(notify).mock.calls[0]![0]).toBe('nia')
    expect(vi.mocked(publish)).toHaveBeenCalledWith(
      'conversation:conv-1',
      expect.objectContaining({ type: 'offer.accepted' }),
    )
  })

  it('creates a single covering milestone when the offer had no plan', async () => {
    seedConversation()
    const offerId = seedOffer()

    const result = await acceptOffer(theo, offerId, client())

    expect(result.milestones).toHaveLength(1)
    expect(result.milestones[0]!.position).toBe(1)
    expect(result.milestones[0]!.amountMinor).toBe(90_000)
  })

  it('cannot be replayed — a second acceptance creates no second project', async () => {
    seedConversation()
    const offerId = seedOffer()

    await acceptOffer(theo, offerId, client())
    const projectsAfterFirst = fake.store.project.length

    await expect(acceptOffer(theo, offerId, client())).rejects.toMatchObject({ status: 409 })

    expect(fake.store.project).toHaveLength(projectsAfterFirst)
    expect(fake.store.project).toHaveLength(1)
    expect(fake.store.milestone).toHaveLength(1)
  })

  it('cannot be accepted by its own sender', async () => {
    seedConversation()
    const offerId = seedOffer()

    await expect(acceptOffer(nia, offerId, client())).rejects.toMatchObject({ status: 403 })
    expect(fake.store.project).toHaveLength(0)
    expect(fake.store.customOffer[0]!.status).toBe('SENT')
  })

  it('cannot be accepted by an unrelated account', async () => {
    seedConversation()
    const offerId = seedOffer()

    await expect(acceptOffer(mallory, offerId, client())).rejects.toMatchObject({ status: 404 })
    expect(fake.store.project).toHaveLength(0)
  })

  it('rejects an offer that expired before the acceptance arrived', async () => {
    seedConversation()
    const offerId = seedOffer({ expiresAt: new Date(Date.now() - 1_000) })

    await expect(acceptOffer(theo, offerId, client())).rejects.toMatchObject({ status: 412 })
    expect(fake.store.project).toHaveLength(0)
    // The status is left untouched; only the expiry job rewrites it.
    expect(fake.store.customOffer[0]!.status).toBe('SENT')
  })

  it('rejects a withdrawn offer', async () => {
    seedConversation()
    const offerId = seedOffer({ status: 'WITHDRAWN' })

    await expect(acceptOffer(theo, offerId, client())).rejects.toMatchObject({ status: 409 })
    expect(fake.store.project).toHaveLength(0)
  })

  it('rejects a declined offer', async () => {
    seedConversation()
    const offerId = seedOffer({ status: 'DECLINED' })

    await expect(acceptOffer(theo, offerId, client())).rejects.toMatchObject({ status: 409 })
  })

  it('refuses to link a conversation that already carries a project', async () => {
    seedConversation()
    const offerId = seedOffer()
    fake.store.project.push({ id: 'project-existing', conversationId: 'conv-1' })

    await expect(acceptOffer(theo, offerId, client())).rejects.toMatchObject({ status: 409 })
  })
})

describe('declineOffer', () => {
  it('lets the recipient decline once', async () => {
    seedConversation()
    const offerId = seedOffer()

    const declined = await declineOffer(theo, offerId, 'Out of budget', client())
    expect(declined.status).toBe('DECLINED')
    expect(fake.store.message.some((m) => m.body?.includes('Out of budget'))).toBe(true)

    await expect(declineOffer(theo, offerId, undefined, client())).rejects.toMatchObject({
      status: 409,
    })
  })

  it('refuses the sender', async () => {
    seedConversation()
    const offerId = seedOffer()

    await expect(declineOffer(nia, offerId, undefined, client())).rejects.toMatchObject({
      status: 403,
    })
  })
})

describe('counterOffer', () => {
  it('marks the original countered and links the replacement', async () => {
    seedConversation()
    const offerId = seedOffer()

    const result = await counterOffer(
      theo,
      offerId,
      offerInput({ priceMinor: 60_000, title: 'Mix only' }),
      client(),
    )

    const original = fake.store.customOffer.find((o) => o.id === offerId)!
    expect(original.status).toBe('COUNTERED')
    expect(original.counterOfferId).toBe(result.offer.id)
    expect(result.originalOfferId).toBe(offerId)

    // The counter travels the other way down the same thread.
    expect(result.offer.senderId).toBe('theo')
    expect(result.offer.recipientId).toBe('nia')
    expect(result.offer.status).toBe('SENT')
    expect(result.offer.conversationId).toBe('conv-1')
    expect(result.message.kind).toBe('OFFER')
    expect(fake.transactionCount).toBe(1)
  })

  it('cannot counter an offer you sent yourself', async () => {
    seedConversation()
    const offerId = seedOffer()

    await expect(counterOffer(nia, offerId, offerInput(), client())).rejects.toMatchObject({
      status: 403,
    })
    expect(fake.store.customOffer).toHaveLength(1)
  })

  it('cannot counter an already accepted offer', async () => {
    seedConversation()
    const offerId = seedOffer({ status: 'ACCEPTED' })

    await expect(counterOffer(theo, offerId, offerInput(), client())).rejects.toMatchObject({
      status: 409,
    })
  })
})

describe('withdrawOffer', () => {
  it('is available to the sender only', async () => {
    seedConversation()
    const offerId = seedOffer()

    await expect(withdrawOffer(theo, offerId, client())).rejects.toMatchObject({ status: 403 })

    const withdrawn = await withdrawOffer(nia, offerId, client())
    expect(withdrawn.status).toBe('WITHDRAWN')
    expect(withdrawn.respondedAt).toBeInstanceOf(Date)
  })

  it('cannot withdraw an offer that was already accepted', async () => {
    seedConversation()
    const offerId = seedOffer({ status: 'ACCEPTED' })

    await expect(withdrawOffer(nia, offerId, client())).rejects.toMatchObject({ status: 409 })
  })
})

describe('expireOffers', () => {
  it('expires only sent offers whose deadline has passed', async () => {
    seedConversation()
    seedOffer({ id: 'stale', expiresAt: new Date(Date.now() - DAY) })
    seedOffer({ id: 'fresh', expiresAt: new Date(Date.now() + DAY) })
    seedOffer({ id: 'accepted', status: 'ACCEPTED', expiresAt: new Date(Date.now() - DAY) })

    const count = await expireOffers(new Date(), client())

    expect(count).toBe(1)
    expect(fake.store.customOffer.find((o) => o.id === 'stale')!.status).toBe('EXPIRED')
    expect(fake.store.customOffer.find((o) => o.id === 'fresh')!.status).toBe('SENT')
    expect(fake.store.customOffer.find((o) => o.id === 'accepted')!.status).toBe('ACCEPTED')
  })
})
