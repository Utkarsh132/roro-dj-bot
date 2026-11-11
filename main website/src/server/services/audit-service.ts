import 'server-only'
import type { AuditLog, Prisma } from '@/generated/prisma'
import type { SessionUser } from '@/lib/auth'
import { pseudonymise } from '@/lib/crypto'
import { db, type DbClient } from '@/lib/db'
import { forbidden } from '@/lib/errors'

/**
 * Audit trail.
 *
 * Every consequential change — a moderation action, a refund, a badge grant, a
 * role change — writes one row here with a before/after snapshot, so "who
 * changed this, and to what" is answerable months later without reading logs.
 *
 * Two rules the rest of the codebase depends on:
 *   * Snapshots pass through `redact` first. An audit row is read by support
 *     staff, so it must never become a second, less protected copy of a
 *     password hash or a session secret.
 *   * IP addresses are pseudonymised on the way in. The trail needs to tell
 *     two actors apart, which equality of a keyed hash already does; it never
 *     needs the address itself.
 */

/**
 * Field names whose values never reach an audit row. Matching is
 * case-insensitive on the whole key, plus the substring rules below — an
 * allowlist would be safer still, but callers pass arbitrary domain rows, so
 * this list is maintained deliberately and reviewed when the schema grows.
 */
export const REDACTED_FIELDS: readonly string[] = [
  'passwordHash',
  'password',
  'newPassword',
  'currentPassword',
  'tokenHash',
  'token',
  'refreshToken',
  'sessionToken',
  'csrfSecret',
  'secret',
  'secretAccessKey',
  'accessKeyId',
  'apiKey',
  'privateKey',
  'authorization',
  'cookie',
  'signature',
  'webhookSecret',
  'authSecret',
  'ipHash',
  'listenerKey',
  'visitorKey',
  'shareToken',
  'guestToken',
  'idempotencyKey',
]

/** Substrings that make any key sensitive regardless of its exact spelling. */
const REDACTED_PATTERNS: readonly string[] = [
  'password',
  'secret',
  'token',
  'apikey',
  'privatekey',
  'credential',
  'authorization',
]

export const REDACTED_PLACEHOLDER = '[redacted]'

const redactedFieldSet = new Set(REDACTED_FIELDS.map((field) => field.toLowerCase()))

export function isRedactedField(key: string): boolean {
  const lower = key.toLowerCase()
  if (redactedFieldSet.has(lower)) return true
  return REDACTED_PATTERNS.some((pattern) => lower.includes(pattern))
}

// A snapshot is a serialised row, not an object graph. Bounding depth stops a
// cyclic or accidentally huge payload from becoming an unreadable audit row.
const MAX_DEPTH = 6
const MAX_ARRAY_ITEMS = 100
const MAX_STRING_LENGTH = 2_000

/**
 * Deep-copy a snapshot, replacing sensitive values with a placeholder. The key
 * is kept so the trail still shows that the field changed — only the value is
 * withheld.
 */
export function redact(value: unknown, depth = 0): Prisma.InputJsonValue {
  if (value === null || value === undefined) return null as unknown as Prisma.InputJsonValue
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'string') {
    return value.length > MAX_STRING_LENGTH ? `${value.slice(0, MAX_STRING_LENGTH)}…[truncated]` : value
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'function' || typeof value === 'symbol') return REDACTED_PLACEHOLDER
  if (depth >= MAX_DEPTH) return '[depth limit]'

  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ARRAY_ITEMS).map((item) => redact(item, depth + 1))
    if (value.length > MAX_ARRAY_ITEMS) items.push(`[${value.length - MAX_ARRAY_ITEMS} more]`)
    return items
  }

  if (typeof value === 'object') {
    const out: Record<string, Prisma.InputJsonValue> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = isRedactedField(key) ? REDACTED_PLACEHOLDER : redact(item, depth + 1)
    }
    return out
  }

  return REDACTED_PLACEHOLDER
}

// ---------------------------------------------------------------------------
// Request context
// ---------------------------------------------------------------------------

/** Where the change came from. Accepts a Request so route handlers can pass theirs. */
export type AuditRequestContext =
  | Request
  | { ipAddress?: string | null; userAgent?: string | null }
  | null
  | undefined

interface RequestFingerprint {
  ipHash: string | null
  userAgent: string | null
}

function fingerprint(request: AuditRequestContext): RequestFingerprint {
  if (!request) return { ipHash: null, userAgent: null }

  let ip: string | null = null
  let userAgent: string | null = null

  if (request instanceof Request) {
    ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || request.headers.get('x-real-ip') || null
    userAgent = request.headers.get('user-agent')
  } else {
    ip = request.ipAddress ?? null
    userAgent = request.userAgent ?? null
  }

  return {
    // Keyed hash, not the address: the trail only ever compares actors.
    ipHash: ip ? pseudonymise('audit-ip', ip) : null,
    userAgent: userAgent ? userAgent.slice(0, 500) : null,
  }
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

export interface RecordAuditInput {
  /** Null for changes made by a scheduled job rather than a person. */
  actor: SessionUser | null
  /** Stable dotted verb, e.g. `track.taken_down`, `badge.verified_granted`. */
  action: string
  subjectType: string
  subjectId?: string | null
  reason?: string | null
  before?: unknown
  after?: unknown
  request?: AuditRequestContext
}

export async function recordAudit(input: RecordAuditInput, client: DbClient = db): Promise<AuditLog> {
  const { ipHash, userAgent } = fingerprint(input.request)

  return client.auditLog.create({
    data: {
      actorId: input.actor?.id ?? null,
      actorRole: input.actor?.staffRole ?? null,
      action: input.action,
      subjectType: input.subjectType,
      subjectId: input.subjectId ?? null,
      reason: input.reason ?? null,
      before: input.before === undefined ? undefined : redact(input.before),
      after: input.after === undefined ? undefined : redact(input.after),
      ipHash,
      userAgent,
    },
  })
}

export interface WithAuditOptions<T> extends Omit<RecordAuditInput, 'before' | 'after'> {
  /** Reads the subject's current state. Called before and after the mutation. */
  snapshot: (client: DbClient) => Promise<unknown>
  mutate: (client: DbClient) => Promise<T>
}

/**
 * Run a mutation with before/after snapshots taken the same way on both sides.
 *
 * Callers that hand-roll this tend to snapshot different shapes before and
 * after, which makes the diff unreadable. One `snapshot` function guarantees
 * the two halves are comparable. The audit row is written with the same client,
 * so inside a transaction the trail commits or rolls back with the change.
 */
export async function withAudit<T>(options: WithAuditOptions<T>, client: DbClient = db): Promise<T> {
  const { snapshot, mutate, ...auditInput } = options
  const before = await snapshot(client)
  const result = await mutate(client)
  const after = await snapshot(client)
  await recordAudit({ ...auditInput, before, after }, client)
  return result
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export interface AuditTrailFilter {
  subjectType?: string
  subjectId?: string
  action?: string
  actorId?: string
  from?: Date
  to?: Date
  limit?: number
  /** Id of the last row from the previous page. */
  cursor?: string
}

/**
 * Read the audit trail. Staff only: the trail spans every user's actions, and
 * exposing "who looked at this" to a subject would leak the moderation process
 * itself. A user-facing activity log is a separate, narrower feature.
 */
export async function listAuditTrail(
  actor: SessionUser | null,
  filter: AuditTrailFilter = {},
  client: DbClient = db,
): Promise<AuditLog[]> {
  if (!actor || actor.staffRole === null) throw forbidden('The audit trail is restricted to Roro staff.')

  const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200)

  return client.auditLog.findMany({
    where: {
      ...(filter.subjectType ? { subjectType: filter.subjectType } : {}),
      ...(filter.subjectId ? { subjectId: filter.subjectId } : {}),
      ...(filter.action ? { action: filter.action } : {}),
      ...(filter.actorId ? { actorId: filter.actorId } : {}),
      ...(filter.from || filter.to
        ? { createdAt: { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lte: filter.to } : {}) } }
        : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit,
    ...(filter.cursor ? { cursor: { id: filter.cursor }, skip: 1 } : {}),
  })
}
