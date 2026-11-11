import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@/lib/auth'
import { AppError } from '@/lib/errors'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/db', () => ({ db: {}, Prisma: { DbNull: 'DbNull', JsonNull: 'JsonNull' } }))
vi.mock('@/lib/rate-limit', () => ({ enforceRateLimit: vi.fn(async () => undefined) }))
vi.mock('@/lib/realtime', () => ({
  channels: { user: (id: string) => `user:${id}`, conversation: (id: string) => `conversation:${id}` },
  publish: vi.fn(async () => undefined),
}))
vi.mock('./notification-service', () => ({ notify: vi.fn(async () => null) }))
vi.mock('./auth-service', () => ({
  withTransaction: async (client: FakeDb, fn: (tx: FakeDb) => Promise<unknown>) =>
    client.$transaction(fn),
}))

import { publish } from '@/lib/realtime'
import { notify } from './notification-service'
import {
  archiveConversation,
  directDedupeKey,
  getOrCreateDirectConversation,
  listMessages,
  markRead,
  sendMessage,
  setTyping,
} from './conversation-service'

// ---------------------------------------------------------------------------
// A small in-memory stand-in for Prisma.
//
// It models only the operations these services actually issue, but it models
// `where` clauses faithfully — including relation predicates — because the whole
// point of the tests below is that authorization lives in the query. A mock that
// ignored `where` would pass no matter what the service asked for.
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
  // An unset column reads as SQL NULL, so a seeded row need not spell out every
  // nullable field for `deletedAt: null` to match it.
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

class FakeDb {
  readonly store: Record<string, Row[]> = {
    user: [],
    block: [],
    conversation: [],
    conversationMember: [],
    message: [],
    messageAttachment: [],
    asset: [],
  }

  transactionCount = 0
  private depth = 0
  /** Every write recorded with the transaction depth it ran at. */
  readonly writes: Array<{ model: string; op: string; depth: number }> = []
  private nextId = 1

  id(prefix: string): string {
    this.nextId += 1
    return `${prefix}-${this.nextId}`
  }

  private relations(model: string, row: Row): Record<string, Row[] | Row | null> {
    switch (model) {
      case 'user':
        return {
          blocksMade: this.store.block.filter((b) => b.blockerId === row.id),
          blocksReceived: this.store.block.filter((b) => b.blockedId === row.id),
        }
      case 'conversation':
        return {
          members: this.store.conversationMember.filter((m) => m.conversationId === row.id),
          messages: this.store.message.filter((m) => m.conversationId === row.id),
          project: null,
        }
      case 'message':
        return {
          conversation: this.store.conversation.find((c) => c.id === row.conversationId) ?? null,
          attachments: this.store.messageAttachment.filter((a) => a.messageId === row.id),
        }
      case 'conversationMember':
        return {
          conversation: this.store.conversation.find((c) => c.id === row.conversationId) ?? null,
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
      if (key === 'NOT') {
        if (this.matches(model, row, condition as Where)) return false
        continue
      }

      const relation = this.relations(model, row)[key]
      if (relation !== undefined) {
        const related = relation
        const clause = condition as Where
        if (Array.isArray(related)) {
          const target = related
          if ('some' in clause) {
            if (!target.some((entry) => this.matches(relatedModel(model, key), entry, clause.some)))
              return false
          }
          if ('none' in clause) {
            if (target.some((entry) => this.matches(relatedModel(model, key), entry, clause.none)))
              return false
          }
          if ('every' in clause) {
            if (!target.every((entry) => this.matches(relatedModel(model, key), entry, clause.every)))
              return false
          }
          continue
        }
        if (related === null) return false
        if (!this.matches(relatedModel(model, key), related, clause)) return false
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
    if (!selection) return { ...row }
    const relations = this.relations(model, row)
    const hydrated: Row = { ...row }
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
    return {
      findFirst: async (args: Row = {}) => {
        const found = rows().find((row) => this.matches(name, row, args.where))
        return found ? this.hydrate(name, found, args.select ?? args.include) : null
      },
      findUnique: async (args: Row) => {
        const found = rows().find((row) => this.matches(name, row, args.where))
        return found ? this.hydrate(name, found, args.select ?? args.include) : null
      },
      findMany: async (args: Row = {}) => {
        let found = rows().filter((row) => this.matches(name, row, args.where))
        if (args.orderBy?.createdAt === 'desc') {
          found = [...found].sort((a, b) => time(b.createdAt) - time(a.createdAt))
        }
        if (args.take) found = found.slice(0, Math.abs(args.take))
        return found.map((row) => this.hydrate(name, row, args.select ?? args.include))
      },
      count: async (args: Row = {}) => rows().filter((row) => this.matches(name, row, args.where)).length,
      create: async (args: Row) => {
        this.record(name, 'create')
        const { data } = args
        const row: Row = { id: data.id ?? this.id(name), createdAt: new Date(), ...scalars(data) }
        rows().push(row)
        for (const [key, value] of Object.entries(data)) {
          if (value && typeof value === 'object' && 'create' in (value as Row)) {
            const children = (value as Row).create
            const list = Array.isArray(children) ? children : [children]
            const childModel = relatedModel(name, key)
            const fk = `${name}Id`
            for (const child of list) {
              this.store[childModel]!.push({
                id: this.id(childModel),
                [fk]: row.id,
                ...scalars(child),
              })
            }
          }
        }
        return this.hydrate(name, row, args.select ?? args.include)
      },
      update: async (args: Row) => {
        this.record(name, 'update')
        const row = rows().find((entry) => this.matches(name, entry, args.where))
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

  get user() {
    return this.model('user')
  }
  get block() {
    return this.model('block')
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

function relatedModel(model: string, key: string): string {
  const map: Record<string, string> = {
    members: model === 'conversation' ? 'conversationMember' : 'projectMember',
    messages: 'message',
    attachments: 'messageAttachment',
    conversation: 'conversation',
    blocksMade: 'block',
    blocksReceived: 'block',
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

const alice = user('alice')
const bob = user('bob')
const mallory = user('mallory')

let fake: FakeDb

function seedUsers(): void {
  for (const person of [alice, bob, mallory]) {
    fake.store.user.push({ id: person.id, deletedAt: null, status: 'ACTIVE' })
  }
}

function seedConversation(memberIds: string[], id = 'conv-1'): string {
  fake.store.conversation.push({
    id,
    kind: 'DIRECT',
    subject: null,
    dedupeKey: directDedupeKey(memberIds[0]!, memberIds[1] ?? memberIds[0]!),
    lastMessageAt: null,
    createdAt: new Date(),
  })
  for (const userId of memberIds) {
    fake.store.conversationMember.push({
      id: `member-${id}-${userId}`,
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

beforeEach(() => {
  vi.clearAllMocks()
  fake = new FakeDb()
  seedUsers()
})

const client = () => fake as unknown as never

// ---------------------------------------------------------------------------

describe('getOrCreateDirectConversation', () => {
  it('derives one dedupe key per pair regardless of who opens the thread', () => {
    expect(directDedupeKey('bob', 'alice')).toBe(directDedupeKey('alice', 'bob'))
  })

  it('creates the thread once and returns the same one on the second open', async () => {
    const first = await getOrCreateDirectConversation(alice, 'bob', client())
    expect(first.created).toBe(true)

    const second = await getOrCreateDirectConversation(bob, 'alice', client())
    expect(second.created).toBe(false)
    expect(second.conversation.id).toBe(first.conversation.id)
    expect(fake.store.conversation).toHaveLength(1)
    expect(fake.store.conversationMember).toHaveLength(2)
  })

  it('refuses when the other party has blocked the actor', async () => {
    fake.store.block.push({ id: 'b1', blockerId: 'bob', blockedId: 'alice' })

    await expect(getOrCreateDirectConversation(alice, 'bob', client())).rejects.toMatchObject({
      status: 404,
    })
    expect(fake.store.conversation).toHaveLength(0)
  })

  it('refuses when the actor has blocked the other party', async () => {
    fake.store.block.push({ id: 'b1', blockerId: 'alice', blockedId: 'bob' })

    await expect(getOrCreateDirectConversation(alice, 'bob', client())).rejects.toBeInstanceOf(
      AppError,
    )
  })

  it('refuses a thread with yourself', async () => {
    await expect(getOrCreateDirectConversation(alice, 'alice', client())).rejects.toMatchObject({
      status: 400,
    })
  })
})

describe('sendMessage', () => {
  it('writes the message, the thread timestamp and the unread counter together', async () => {
    const conversationId = seedConversation(['alice', 'bob'])

    const message = await sendMessage(alice, conversationId, { body: 'Hello' }, client())

    expect(message.kind).toBe('TEXT')
    expect(fake.transactionCount).toBe(1)
    // Every write of the trio ran inside that one transaction.
    expect(fake.writes.filter((write) => write.depth === 0)).toHaveLength(0)
    expect(fake.writes.map((write) => `${write.model}.${write.op}`)).toEqual([
      'message.create',
      'conversation.update',
      'conversationMember.updateMany',
      // Clearing isRequest: replying to a message request accepts it. In the
      // same transaction as the message on purpose — a send that fails must
      // not leave the request accepted for a message nobody received.
      'conversationMember.updateMany',
    ])

    const thread = fake.store.conversation[0]!
    expect(thread.lastMessageAt).toEqual(message.createdAt)

    const senderMember = fake.store.conversationMember.find((m) => m.userId === 'alice')!
    const recipientMember = fake.store.conversationMember.find((m) => m.userId === 'bob')!
    expect(senderMember.unreadCount).toBe(0)
    expect(recipientMember.unreadCount).toBe(1)

    expect(vi.mocked(publish)).toHaveBeenCalledWith(
      `conversation:${conversationId}`,
      expect.objectContaining({ type: 'message.created' }),
    )
    expect(vi.mocked(notify)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(notify).mock.calls[0]![0]).toBe('bob')
  })

  it('does not notify a member who muted the thread', async () => {
    const conversationId = seedConversation(['alice', 'bob'])
    fake.store.conversationMember.find((m) => m.userId === 'bob')!.isMuted = true

    await sendMessage(alice, conversationId, { body: 'Hello' }, client())

    expect(vi.mocked(notify)).not.toHaveBeenCalled()
    // The unread badge still moves; muting silences the ping, not the count.
    expect(fake.store.conversationMember.find((m) => m.userId === 'bob')!.unreadCount).toBe(1)
  })

  it('refuses a non-participant and writes nothing', async () => {
    const conversationId = seedConversation(['alice', 'bob'])

    await expect(
      sendMessage(mallory, conversationId, { body: 'Let me in' }, client()),
    ).rejects.toMatchObject({ status: 404 })

    expect(fake.store.message).toHaveLength(0)
    expect(fake.writes).toHaveLength(0)
    expect(vi.mocked(publish)).not.toHaveBeenCalled()
  })

  it('refuses an attachment the sender does not own', async () => {
    const conversationId = seedConversation(['alice', 'bob'])
    fake.store.asset.push({ id: 'asset-1', ownerId: 'bob', status: 'READY' })

    await expect(
      sendMessage(alice, conversationId, { assetIds: ['asset-1'] }, client()),
    ).rejects.toMatchObject({ status: 404 })
    expect(fake.store.message).toHaveLength(0)
  })

  it('accepts an attachment the sender owns', async () => {
    const conversationId = seedConversation(['alice', 'bob'])
    fake.store.asset.push({ id: 'asset-1', ownerId: 'alice', status: 'READY' })

    const message = await sendMessage(alice, conversationId, { assetIds: ['asset-1'] }, client())

    expect(message.kind).toBe('ATTACHMENT')
    expect(fake.store.messageAttachment).toHaveLength(1)
  })

  it('refuses an empty message', async () => {
    const conversationId = seedConversation(['alice', 'bob'])
    await expect(sendMessage(alice, conversationId, { body: '   ' }, client())).rejects.toMatchObject(
      { status: 400 },
    )
  })

  it('refuses a hand-rolled system message', async () => {
    const conversationId = seedConversation(['alice', 'bob'])
    await expect(
      sendMessage(alice, conversationId, { kind: 'SYSTEM', body: 'Offer accepted' }, client()),
    ).rejects.toMatchObject({ status: 403 })
  })
})

describe('listMessages', () => {
  it('returns the thread to a participant', async () => {
    const conversationId = seedConversation(['alice', 'bob'])
    await sendMessage(alice, conversationId, { body: 'Hello' }, client())

    const page = await listMessages(bob, conversationId, {}, client())
    expect(page.items).toHaveLength(1)
    expect(page.nextCursor).toBeNull()
  })

  it('refuses a non-participant rather than returning an empty page', async () => {
    const conversationId = seedConversation(['alice', 'bob'])
    await sendMessage(alice, conversationId, { body: 'Hello' }, client())

    await expect(listMessages(mallory, conversationId, {}, client())).rejects.toMatchObject({
      status: 404,
    })
  })
})

describe('read state', () => {
  it('clears only the actor’s own unread counter', async () => {
    const conversationId = seedConversation(['alice', 'bob'])
    await sendMessage(alice, conversationId, { body: 'Hello' }, client())

    await markRead(bob, conversationId, client())

    expect(fake.store.conversationMember.find((m) => m.userId === 'bob')!.unreadCount).toBe(0)
    expect(fake.store.conversationMember.find((m) => m.userId === 'bob')!.lastReadAt).toBeInstanceOf(
      Date,
    )
  })

  it('refuses to mark a thread the actor is not in', async () => {
    const conversationId = seedConversation(['alice', 'bob'])
    await expect(markRead(mallory, conversationId, client())).rejects.toMatchObject({ status: 404 })
  })

  it('archives per member, not per thread', async () => {
    const conversationId = seedConversation(['alice', 'bob'])
    await archiveConversation(alice, conversationId, true, client())

    expect(fake.store.conversationMember.find((m) => m.userId === 'alice')!.isArchived).toBe(true)
    expect(fake.store.conversationMember.find((m) => m.userId === 'bob')!.isArchived).toBe(false)
  })
})

describe('setTyping', () => {
  it('publishes without persisting anything', async () => {
    const conversationId = seedConversation(['alice', 'bob'])

    await setTyping(alice, conversationId, true, client())

    expect(vi.mocked(publish)).toHaveBeenCalledWith(
      `conversation:${conversationId}`,
      expect.objectContaining({ type: 'message.typing' }),
    )
    expect(fake.writes).toHaveLength(0)
    expect(fake.store.message).toHaveLength(0)
  })

  it('refuses a non-participant', async () => {
    const conversationId = seedConversation(['alice', 'bob'])
    await expect(setTyping(mallory, conversationId, true, client())).rejects.toMatchObject({
      status: 404,
    })
    expect(vi.mocked(publish)).not.toHaveBeenCalled()
  })
})
