import 'server-only'
import type {
  CollaboratorRole,
  Prisma,
  PrismaClient,
  RightsHolder,
  RightsRecord,
  RightsRecordKind,
} from '@/generated/prisma'
import { hasStaffRole, type SessionUser } from '@/lib/auth'
import { randomToken, sha256Hex } from '@/lib/crypto'
import { db, type DbClient, type Tx } from '@/lib/db'
import { badRequest, conflict, forbidden, notFound, validationFailed } from '@/lib/errors'

/**
 * Rights declarations and rights records.
 *
 * A rights record is Roro's transaction-protection artefact: an immutable,
 * hash-chained snapshot of what was agreed, by whom, and when. Three properties
 * make it worth anything, and all three are enforced here:
 *
 *   * **Canonical hashing.** `contentHash` is SHA-256 over a canonical JSON
 *     encoding with stable key ordering, so re-serialising the same payload —
 *     in another process, another Node version, after a round trip through
 *     Postgres `Json` — produces the same hash. A hash over `JSON.stringify`
 *     would depend on key insertion order and would fail verification for no
 *     reason.
 *   * **Chaining.** Each record carries the previous record's hash *inside* the
 *     hashed payload as well as in its own column, so altering one record
 *     breaks its own hash and every later link. Storing the link outside the
 *     hash would let it be rewritten silently.
 *   * **Immutability.** There is deliberately no update path in this file.
 *     Superseding facts are recorded as a new record, never as an edit.
 *
 * What a rights record is NOT: it is not a determination of ownership, not a
 * registration with any collecting society or copyright office, and not proof
 * that the declaring party held the rights they declared. It is evidence of
 * what was stated and agreed on this platform at a point in time. That
 * limitation is written into every payload so it travels with the document.
 */

export const RIGHTS_RECORD_DISCLAIMER =
  'This record evidences what the named parties agreed on Roro at the time ' +
  'shown, and that the content has not changed since. It is not a legal ' +
  'determination of ownership, not a registration with any copyright office or ' +
  'collecting society, and not verification that a declaring party held the ' +
  'rights they declared. Shares shown are as declared by the parties.'

function hasTransaction(client: DbClient): client is PrismaClient {
  return typeof (client as PrismaClient).$transaction === 'function'
}

async function inTransaction<T>(client: DbClient, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (hasTransaction(client)) return client.$transaction(fn)
  return fn(client as Tx)
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
}

// ---------------------------------------------------------------------------
// Canonical JSON
// ---------------------------------------------------------------------------

export class CanonicalJsonError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CanonicalJsonError'
  }
}

/**
 * Deterministic JSON encoding.
 *
 * Object keys are sorted by code unit, `undefined` members are dropped, `Date`
 * is encoded as an ISO-8601 string, and anything that cannot round-trip — NaN,
 * Infinity, BigInt, functions, symbols — throws rather than being coerced into
 * something that would hash differently on the way back.
 *
 * Arrays keep their order: a list of splits is data, not a set.
 */
export function canonicalJson(value: unknown): string {
  const encode = (input: unknown, path: string): string => {
    if (input === null) return 'null'

    if (input instanceof Date) {
      if (Number.isNaN(input.getTime())) {
        throw new CanonicalJsonError(`Invalid date at ${path}.`)
      }
      return JSON.stringify(input.toISOString())
    }

    switch (typeof input) {
      case 'string':
        return JSON.stringify(input)
      case 'boolean':
        return input ? 'true' : 'false'
      case 'number':
        if (!Number.isFinite(input)) {
          throw new CanonicalJsonError(`Non-finite number at ${path} cannot be hashed.`)
        }
        // -0 and 0 must encode identically, or two equal payloads would hash
        // differently.
        return JSON.stringify(input === 0 ? 0 : input)
      case 'bigint':
        throw new CanonicalJsonError(`BigInt at ${path} cannot be hashed; store it as a string.`)
      case 'function':
      case 'symbol':
      case 'undefined':
        throw new CanonicalJsonError(`Value of type ${typeof input} at ${path} cannot be hashed.`)
      default:
        break
    }

    if (Array.isArray(input)) {
      return `[${input.map((item, index) => encode(item === undefined ? null : item, `${path}[${index}]`)).join(',')}]`
    }

    const record = input as Record<string, unknown>
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${encode(record[key], `${path}.${key}`)}`)
      .join(',')}}`
  }

  return encode(value, '$')
}

/** SHA-256 over the canonical encoding. The only way a content hash is made. */
export function contentHashOf(payload: unknown): string {
  return sha256Hex(canonicalJson(payload))
}

// ---------------------------------------------------------------------------
// Declared splits
// ---------------------------------------------------------------------------

export interface RightsHolderInput {
  /** A Roro account, or `externalName` for a collaborator without one. */
  userId?: string | null
  externalName?: string | null
  role: CollaboratorRole
  masterShareBps: number
  publishingShareBps: number
}

export interface DeclareRightsInput {
  trackId?: string
  projectId?: string
  holders: RightsHolderInput[]
}

export const TOTAL_SHARE_BPS = 10_000
const MAX_HOLDERS = 20

/**
 * Both split sets must total exactly 100%.
 *
 * Basis points are integers, so "exactly" is achievable and is therefore the
 * requirement: 99.99% is not a rounding artefact, it is an undeclared 0.01%
 * that somebody will argue about later. Master and publishing are checked
 * separately because they are genuinely different rights and routinely split
 * differently.
 */
export function assertSharesSumTo10000(holders: RightsHolderInput[]): void {
  if (holders.length === 0) throw badRequest('Declare at least one rights holder.')
  if (holders.length > MAX_HOLDERS) {
    throw badRequest(`Declare at most ${MAX_HOLDERS} rights holders.`)
  }

  const fieldErrors: Record<string, string[]> = {}
  let master = 0
  let publishing = 0

  for (const [index, holder] of holders.entries()) {
    if (!holder.userId && !holder.externalName?.trim()) {
      ;(fieldErrors[`holders.${index}`] ??= []).push('Name the rights holder or link a Roro account.')
    }
    for (const [field, value] of [
      ['masterShareBps', holder.masterShareBps],
      ['publishingShareBps', holder.publishingShareBps],
    ] as const) {
      if (!Number.isInteger(value) || value < 0 || value > TOTAL_SHARE_BPS) {
        ;(fieldErrors[`holders.${index}.${field}`] ??= []).push(
          'Shares are whole basis points between 0 and 10000 (10000 = 100%).',
        )
      }
    }
    master += holder.masterShareBps
    publishing += holder.publishingShareBps
  }

  if (Object.keys(fieldErrors).length > 0) {
    throw validationFailed(fieldErrors, 'Check the declared shares.')
  }
  if (master !== TOTAL_SHARE_BPS) {
    throw badRequest(
      `Master shares must add up to exactly 100% (10000 bps). They currently add up to ${(master / 100).toFixed(2)}%.`,
    )
  }
  if (publishing !== TOTAL_SHARE_BPS) {
    throw badRequest(
      `Publishing shares must add up to exactly 100% (10000 bps). They currently add up to ${(publishing / 100).toFixed(2)}%.`,
    )
  }
}

/**
 * Declare (or re-declare) the splits for a track or a project.
 *
 * Only a party to the work may declare: the producer of a track, or the client
 * or provider on a project. A declaration is self-reported — `agreedAt` is set
 * only for the declarer's own line, because nobody can agree on someone else's
 * behalf, and the record says so.
 */
export async function declareRights(
  actor: SessionUser,
  input: DeclareRightsInput,
  client: DbClient = db,
): Promise<RightsHolder[]> {
  if (Boolean(input.trackId) === Boolean(input.projectId)) {
    throw badRequest('Declare rights against either a track or a project, not both.')
  }
  assertSharesSumTo10000(input.holders)

  const isStaff = hasStaffRole(actor, 'SUPPORT')

  if (input.trackId) {
    const track = await client.track.findFirst({
      where: { id: input.trackId, deletedAt: null, ...(isStaff ? {} : { producerId: actor.id }) },
      select: { id: true },
    })
    if (!track) throw notFound('Track not found.')
  } else {
    const project = await client.project.findFirst({
      where: {
        id: input.projectId,
        ...(isStaff ? {} : { OR: [{ clientId: actor.id }, { providerId: actor.id }] }),
      },
      select: { id: true },
    })
    if (!project) throw notFound('Project not found.')
  }

  const userIds = input.holders
    .map((holder) => holder.userId)
    .filter((userId): userId is string => Boolean(userId))
  if (userIds.length > 0) {
    const found = await client.user.findMany({
      where: { id: { in: userIds }, deletedAt: null },
      select: { id: true },
    })
    if (found.length !== new Set(userIds).size) {
      throw badRequest('One of the linked accounts could not be found.')
    }
  }

  const subject = input.trackId
    ? { trackId: input.trackId, projectId: null }
    : { trackId: null, projectId: input.projectId ?? null }

  return inTransaction(client, async (tx) => {
    // A declaration is replaced wholesale: a partial edit could leave the
    // stored shares summing to something other than 100%, which is the one
    // state this model must never be in.
    await tx.rightsHolder.deleteMany({
      where: input.trackId ? { trackId: input.trackId } : { projectId: input.projectId },
    })

    for (const holder of input.holders) {
      await tx.rightsHolder.create({
        data: {
          ...subject,
          userId: holder.userId ?? null,
          externalName: holder.externalName?.trim() || null,
          role: holder.role,
          masterShareBps: holder.masterShareBps,
          publishingShareBps: holder.publishingShareBps,
          declaredById: actor.id,
          // Only the declarer has agreed. Everyone else is self-reported until
          // they confirm, and the payload records that distinction.
          agreedAt: holder.userId && holder.userId === actor.id ? new Date() : null,
        },
      })
    }

    return tx.rightsHolder.findMany({
      where: input.trackId ? { trackId: input.trackId } : { projectId: input.projectId },
      orderBy: { createdAt: 'asc' },
    })
  })
}

export async function listRightsHolders(
  subject: { trackId?: string; projectId?: string },
  client: DbClient = db,
): Promise<RightsHolder[]> {
  if (Boolean(subject.trackId) === Boolean(subject.projectId)) {
    throw badRequest('Ask for the rights holders of either a track or a project.')
  }
  return client.rightsHolder.findMany({
    where: subject.trackId ? { trackId: subject.trackId } : { projectId: subject.projectId },
    orderBy: { createdAt: 'asc' },
  })
}

// ---------------------------------------------------------------------------
// Record payloads
// ---------------------------------------------------------------------------

export interface RightsPartyPayload {
  role: string
  userId: string | null
  handle: string | null
  displayName: string
}

export interface RightsSplitPayload {
  userId: string | null
  name: string
  role: CollaboratorRole
  masterShareBps: number
  publishingShareBps: number
  /** False means self-reported by the declarer, not confirmed by this person. */
  agreed: boolean
}

export interface RightsRecordPayload {
  version: 1
  kind: RightsRecordKind
  number: string
  generatedAt: string
  work: Record<string, unknown>
  parties: RightsPartyPayload[]
  terms: Record<string, unknown>
  splits: { master: RightsSplitPayload[]; publishing: RightsSplitPayload[] }
  /** Chained inside the hashed payload, so the link itself is tamper-evident. */
  chain: { previousNumber: string | null; previousHash: string | null }
  disclaimer: string
}

const NUMBER_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export function generateRightsRecordNumber(
  now: Date = new Date(),
  randomSource: (bytes: number) => string = randomToken,
): string {
  const raw = randomSource(24).replace(/[^a-zA-Z0-9]/g, '')
  const body = Array.from({ length: 8 }, (_, index) => {
    const code = raw.charCodeAt(index % raw.length) + index
    return NUMBER_ALPHABET[code % NUMBER_ALPHABET.length]
  }).join('')
  return `ROR-R-${now.getUTCFullYear()}-${body}`
}

function toSplitPayload(holders: RightsHolder[]): RightsSplitPayload[] {
  return holders.map((holder) => ({
    userId: holder.userId,
    name: holder.externalName ?? holder.userId ?? 'Unnamed holder',
    role: holder.role,
    masterShareBps: holder.masterShareBps,
    publishingShareBps: holder.publishingShareBps,
    agreed: holder.agreedAt !== null,
  }))
}

async function buildLicencePayload(
  tx: Tx,
  licenceId: string,
  number: string,
  generatedAt: Date,
): Promise<RightsRecordPayload> {
  const licence = await tx.licence.findUnique({
    where: { id: licenceId },
    include: {
      track: {
        include: {
          producer: { select: { id: true, handle: true, displayName: true } },
          rightsHolders: true,
        },
      },
      holder: { select: { id: true, handle: true, displayName: true } },
      issuer: { select: { id: true, handle: true, displayName: true } },
      template: { select: { key: true, name: true, version: true } },
      orderItem: { select: { id: true, orderId: true, totalMinor: true, currency: true } },
    },
  })
  if (!licence) throw notFound('Licence not found.')

  const holders = licence.track.rightsHolders
  return {
    version: 1,
    kind: 'LICENCE',
    number,
    generatedAt: generatedAt.toISOString(),
    work: {
      trackId: licence.track.id,
      title: licence.track.title,
      slug: licence.track.slug,
      bpm: licence.track.bpm,
      musicalKey: licence.track.musicalKey,
      sampleDeclaration: licence.track.sampleDeclaration,
    },
    parties: [
      {
        role: 'LICENSOR',
        userId: licence.issuer.id,
        handle: licence.issuer.handle,
        displayName: licence.issuer.displayName,
      },
      {
        role: 'LICENSEE',
        userId: licence.holder.id,
        handle: licence.holder.handle,
        displayName: licence.holder.displayName,
      },
    ],
    terms: {
      licenceId: licence.id,
      licenceNumber: licence.number,
      issuedAt: licence.issuedAt.toISOString(),
      expiresAt: licence.expiresAt?.toISOString() ?? null,
      template: licence.template,
      priceMinor: licence.priceMinor,
      currency: licence.currency,
      orderItemId: licence.orderItemId,
      orderId: licence.orderItem?.orderId ?? null,
      // The full snapshot is carried verbatim: the record must be readable
      // without joining back to rows that may have changed since.
      termsSnapshot: licence.termsSnapshot as unknown as Record<string, unknown>,
      bodyHash: sha256Hex(licence.bodyMarkdown),
    },
    splits: { master: toSplitPayload(holders), publishing: toSplitPayload(holders) },
    chain: { previousNumber: null, previousHash: null },
    disclaimer: RIGHTS_RECORD_DISCLAIMER,
  }
}

async function buildProjectPayload(
  tx: Tx,
  projectId: string,
  kind: Extract<RightsRecordKind, 'PROJECT_COMPLETION' | 'COLLABORATION'>,
  number: string,
  generatedAt: Date,
): Promise<RightsRecordPayload> {
  const project = await tx.project.findUnique({
    where: { id: projectId },
    include: {
      client: { select: { id: true, handle: true, displayName: true } },
      provider: { select: { id: true, handle: true, displayName: true } },
      rightsHolders: true,
      members: { include: { user: { select: { id: true, handle: true, displayName: true } } } },
      milestones: { select: { id: true, title: true, amountMinor: true, currency: true, status: true } },
    },
  })
  if (!project) throw notFound('Project not found.')

  return {
    version: 1,
    kind,
    number,
    generatedAt: generatedAt.toISOString(),
    work: {
      projectId: project.id,
      projectNumber: project.number,
      title: project.title,
      genres: project.genres,
    },
    parties: [
      {
        role: 'CLIENT',
        userId: project.client.id,
        handle: project.client.handle,
        displayName: project.client.displayName,
      },
      {
        role: 'PROVIDER',
        userId: project.provider.id,
        handle: project.provider.handle,
        displayName: project.provider.displayName,
      },
      ...project.members.map<RightsPartyPayload>((member) => ({
        role: member.role,
        userId: member.user.id,
        handle: member.user.handle,
        displayName: member.user.displayName,
      })),
    ],
    terms: {
      status: project.status,
      budgetMinor: project.budgetMinor,
      currency: project.currency,
      deliveryDays: project.deliveryDays,
      revisionsAllowed: project.revisionsAllowed,
      acceptedAt: project.acceptedAt?.toISOString() ?? null,
      deliveredAt: project.deliveredAt?.toISOString() ?? null,
      completedAt: project.completedAt?.toISOString() ?? null,
      milestones: project.milestones,
      orderItemId: project.orderItemId,
    },
    splits: {
      master: toSplitPayload(project.rightsHolders),
      publishing: toSplitPayload(project.rightsHolders),
    },
    chain: { previousNumber: null, previousHash: null },
    disclaimer: RIGHTS_RECORD_DISCLAIMER,
  }
}

// ---------------------------------------------------------------------------
// Generation
// ---------------------------------------------------------------------------

export interface GenerateRightsRecordInput {
  licenceId?: string
  projectId?: string
  distributionId?: string
}

/**
 * A record covers exactly one subject.
 *
 * Counted rather than compared pairwise: with three subject types a chain of
 * `Boolean(a) === Boolean(b)` tests silently admits the case where all three
 * are supplied.
 */
function subjectOf(input: GenerateRightsRecordInput): 'licence' | 'project' | 'distribution' {
  const supplied = [
    input.licenceId ? ('licence' as const) : null,
    input.projectId ? ('project' as const) : null,
    input.distributionId ? ('distribution' as const) : null,
  ].filter((value): value is 'licence' | 'project' | 'distribution' => value !== null)

  if (supplied.length !== 1) {
    throw badRequest('A rights record covers exactly one licence, project or distribution.')
  }
  return supplied[0]
}

function findBySubject(tx: Tx, input: GenerateRightsRecordInput): Promise<RightsRecord | null> {
  if (input.licenceId) return tx.rightsRecord.findUnique({ where: { licenceId: input.licenceId } })
  if (input.projectId) return tx.rightsRecord.findUnique({ where: { projectId: input.projectId } })
  return tx.rightsRecord.findUnique({ where: { distributionId: input.distributionId } })
}

/**
 * The payload for a royalty distribution.
 *
 * Deliberately a full snapshot rather than ids to join back on: the splits it
 * records live on `RightsHolder`, which is replaced wholesale whenever anyone
 * re-declares. Six months later the only surviving evidence of what the shares
 * were *when the money moved* is this payload, and its hash is what makes it
 * evidence rather than an assertion.
 */
async function buildDistributionPayload(
  tx: Tx,
  distributionId: string,
  number: string,
  generatedAt: Date,
): Promise<RightsRecordPayload> {
  const distribution = await tx.royaltyDistribution.findUnique({
    where: { id: distributionId },
    include: {
      work: { include: { track: { select: { id: true, slug: true, title: true } } } },
      allocations: {
        include: { user: { select: { id: true, handle: true, displayName: true } } },
        orderBy: { createdAt: 'asc' },
      },
    },
  })
  if (!distribution) throw notFound('Royalty distribution not found.')

  const splits: RightsSplitPayload[] = distribution.allocations.map((allocation) => ({
    userId: allocation.userId,
    name: allocation.user?.displayName ?? allocation.externalName ?? 'Unnamed writer',
    role: 'SONGWRITER',
    masterShareBps: 0,
    publishingShareBps: allocation.shareBps,
    // A royalty allocation is computed from a declaration, not agreed afresh
    // by the recipient, and the payload must not imply otherwise.
    agreed: false,
  }))

  return {
    version: 1,
    kind: 'ROYALTY_DISTRIBUTION',
    number,
    generatedAt: generatedAt.toISOString(),
    work: {
      workId: distribution.workId,
      iswc: distribution.work?.iswc ?? null,
      title: distribution.work?.title ?? null,
      trackId: distribution.work?.track.id ?? null,
      trackSlug: distribution.work?.track.slug ?? null,
    },
    parties: distribution.allocations
      .filter((allocation) => allocation.user)
      .map<RightsPartyPayload>((allocation) => ({
        role: 'PAYEE',
        userId: allocation.user!.id,
        handle: allocation.user!.handle,
        displayName: allocation.user!.displayName,
      })),
    terms: {
      distributionId: distribution.id,
      externalId: distribution.externalId,
      period: distribution.period,
      currency: distribution.currency,
      grossMinor: distribution.grossMinor,
      platformFeeBps: distribution.platformFeeBps,
      platformFeeMinor: distribution.platformFeeMinor,
      netMinor: distribution.netMinor,
      unclaimedMinor: distribution.unclaimedMinor,
      status: distribution.status,
      receivedAt: distribution.receivedAt.toISOString(),
      allocations: distribution.allocations.map((allocation) => ({
        userId: allocation.userId,
        externalName: allocation.externalName,
        shareBps: allocation.shareBps,
        amountMinor: allocation.amountMinor,
        state: allocation.state,
      })),
    },
    splits: { master: [], publishing: splits },
    chain: { previousNumber: null, previousHash: null },
    disclaimer: RIGHTS_RECORD_DISCLAIMER,
  }
}

/**
 * Generate the record for a licence or a project, in one transaction.
 *
 * Idempotent by subject: `RightsRecord.licenceId` and `.projectId` are unique,
 * so a retried webhook or a re-run job returns the existing record instead of
 * forking the chain.
 *
 * CONCURRENCY: the previous hash is read inside the transaction, but Postgres's
 * default READ COMMITTED isolation means two records generated at the same
 * instant can both chain onto the same predecessor. `verifyRightsChain` reports
 * that as a fork rather than hiding it; closing it entirely needs a serialisable
 * transaction or an advisory lock around the tail of the chain, which is a
 * database-level decision for the schema owner.
 */
export async function generateRightsRecord(
  kind: RightsRecordKind,
  input: GenerateRightsRecordInput,
  client: DbClient = db,
): Promise<RightsRecord> {
  const subject = subjectOf(input)
  if (kind === 'LICENCE' && subject !== 'licence') {
    throw badRequest('A licence rights record needs a licence.')
  }
  if (kind === 'ROYALTY_DISTRIBUTION' && subject !== 'distribution') {
    throw badRequest('A royalty rights record needs a distribution.')
  }
  if (kind !== 'LICENCE' && kind !== 'ROYALTY_DISTRIBUTION' && subject !== 'project') {
    throw badRequest('A project rights record needs a project.')
  }

  return inTransaction(client, async (tx) => {
    const existing = await findBySubject(tx, input)
    if (existing) return existing

    const generatedAt = new Date()
    const previous = await tx.rightsRecord.findFirst({
      orderBy: { sequence: 'desc' },
      select: { number: true, contentHash: true },
    })

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const number = generateRightsRecordNumber(generatedAt)
      let payload: RightsRecordPayload
      if (subject === 'licence') {
        payload = await buildLicencePayload(tx, input.licenceId as string, number, generatedAt)
      } else if (subject === 'distribution') {
        payload = await buildDistributionPayload(
          tx,
          input.distributionId as string,
          number,
          generatedAt,
        )
      } else {
        payload = await buildProjectPayload(
          tx,
          input.projectId as string,
          kind === 'PROJECT_COMPLETION' ? 'PROJECT_COMPLETION' : 'COLLABORATION',
          number,
          generatedAt,
        )
      }

      payload.chain = {
        previousNumber: previous?.number ?? null,
        previousHash: previous?.contentHash ?? null,
      }

      try {
        return await tx.rightsRecord.create({
          data: {
            number,
            kind,
            licenceId: input.licenceId ?? null,
            projectId: input.projectId ?? null,
            distributionId: input.distributionId ?? null,
            payload: payload as unknown as Prisma.InputJsonValue,
            contentHash: contentHashOf(payload),
            previousHash: previous?.contentHash ?? null,
            generatedAt,
          },
        })
      } catch (error) {
        // A number collision is retryable. A duplicate subject means a
        // concurrent generation won; return its record rather than failing.
        if (!isUniqueViolation(error)) throw error
        const raced = await findBySubject(tx, input)
        if (raced) return raced
      }
    }

    throw conflict('Could not allocate a rights record number. Please try again.')
  })
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

export interface RightsVerification {
  recordId: string
  number: string
  generatedAt: Date
  /** True only when the content hash matches AND the chain link checks out. */
  isValid: boolean
  contentHashMatches: boolean
  chainMatches: boolean
  storedContentHash: string
  computedContentHash: string
  storedPreviousHash: string | null
  expectedPreviousHash: string | null
  /** Human-readable problems, in the order they were found. Empty when valid. */
  issues: string[]
}

/**
 * Recompute a record's hash and check its link to the previous record.
 *
 * Returns a structured result instead of throwing on failure: "this record does
 * not verify" is an answer the caller must be able to show a user, not an
 * exception to swallow.
 */
export async function verifyRightsRecord(
  recordId: string,
  client: DbClient = db,
): Promise<RightsVerification> {
  const record = await client.rightsRecord.findUnique({ where: { id: recordId } })
  if (!record) throw notFound('Rights record not found.')

  const issues: string[] = []

  let computedContentHash = ''
  try {
    computedContentHash = contentHashOf(record.payload)
  } catch (error) {
    issues.push(
      `The stored payload could not be canonicalised: ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
  }
  const contentHashMatches = computedContentHash === record.contentHash
  if (!contentHashMatches) {
    issues.push('The content hash does not match the stored payload — this record has changed since it was generated.')
  }

  const payload = record.payload as unknown as Partial<RightsRecordPayload> | null
  const payloadPreviousHash = payload?.chain?.previousHash ?? null
  if (payloadPreviousHash !== record.previousHash) {
    issues.push('The chain link inside the payload disagrees with the stored previous hash.')
  }

  const previous = await client.rightsRecord.findFirst({
    where: { sequence: { lt: record.sequence } },
    orderBy: { sequence: 'desc' },
    select: { id: true, number: true, contentHash: true },
  })
  const expectedPreviousHash = previous?.contentHash ?? null

  let chainMatches = record.previousHash === expectedPreviousHash
  if (!chainMatches) {
    issues.push(
      previous
        ? `This record should chain to ${previous.number} but its previous hash does not match.`
        : 'This record claims a predecessor, but it is the first record in the chain.',
    )
  }
  if (payloadPreviousHash !== record.previousHash) chainMatches = false

  return {
    recordId: record.id,
    number: record.number,
    generatedAt: record.generatedAt,
    isValid: contentHashMatches && chainMatches,
    contentHashMatches,
    chainMatches,
    storedContentHash: record.contentHash,
    computedContentHash,
    storedPreviousHash: record.previousHash,
    expectedPreviousHash,
    issues,
  }
}

export interface ChainVerification {
  checked: number
  valid: number
  /** Records whose hash or link failed, oldest first. */
  failures: RightsVerification[]
  /** Records that share a predecessor — a fork, usually from a concurrent write. */
  forks: Array<{ previousHash: string; recordNumbers: string[] }>
}

/**
 * Walk the chain. Restricted to staff: it reads every record, and the answer is
 * an integrity statement about the platform rather than about one agreement.
 */
export async function verifyRightsChain(
  actor: SessionUser,
  options: { limit?: number } = {},
  client: DbClient = db,
): Promise<ChainVerification> {
  if (!hasStaffRole(actor, 'SUPPORT')) {
    throw forbidden('Chain verification is restricted to Roro staff.')
  }
  const limit = Math.min(Math.max(options.limit ?? 500, 1), 5_000)

  const records = await client.rightsRecord.findMany({
    orderBy: { sequence: 'desc' },
    take: limit,
    select: { id: true, number: true, previousHash: true },
  })

  const failures: RightsVerification[] = []
  let valid = 0
  for (const record of [...records].reverse()) {
    const verification = await verifyRightsRecord(record.id, client)
    if (verification.isValid) valid += 1
    else failures.push(verification)
  }

  const byPrevious = new Map<string, string[]>()
  for (const record of records) {
    if (!record.previousHash) continue
    byPrevious.set(record.previousHash, [
      ...(byPrevious.get(record.previousHash) ?? []),
      record.number,
    ])
  }
  const forks = [...byPrevious.entries()]
    .filter(([, numbers]) => numbers.length > 1)
    .map(([previousHash, recordNumbers]) => ({ previousHash, recordNumbers }))

  return { checked: records.length, valid, failures, forks }
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/**
 * Only the parties to the underlying agreement, plus staff, may read a record.
 * The party test is part of the query — a record belonging to two other people
 * is not found rather than found-and-refused.
 */
function partyPredicate(actorId: string): Prisma.RightsRecordWhereInput {
  return {
    OR: [
      { licence: { holderId: actorId } },
      { licence: { issuerId: actorId } },
      { licence: { track: { producerId: actorId } } },
      { licence: { track: { rightsHolders: { some: { userId: actorId } } } } },
      { project: { clientId: actorId } },
      { project: { providerId: actorId } },
      { project: { members: { some: { userId: actorId } } } },
      { project: { rightsHolders: { some: { userId: actorId } } } },
    ],
  }
}

const rightsRecordInclude = {
  licence: {
    select: {
      id: true,
      number: true,
      status: true,
      track: { select: { id: true, slug: true, title: true } },
    },
  },
  project: { select: { id: true, number: true, title: true, status: true } },
} satisfies Prisma.RightsRecordInclude

export type RightsRecordDetail = Prisma.RightsRecordGetPayload<{
  include: typeof rightsRecordInclude
}>

export async function getRightsRecord(
  actor: SessionUser,
  recordId: string,
  client: DbClient = db,
): Promise<RightsRecordDetail> {
  const record = await client.rightsRecord.findFirst({
    where: {
      id: recordId,
      ...(hasStaffRole(actor, 'SUPPORT') ? {} : partyPredicate(actor.id)),
    },
    include: rightsRecordInclude,
  })
  if (!record) throw notFound('Rights record not found.')
  return record
}

export interface ListRightsRecordsInput {
  kind?: RightsRecordKind
  trackId?: string
  projectId?: string
  cursor?: string
  limit?: number
}

export interface RightsRecordPage {
  items: RightsRecordDetail[]
  nextCursor: string | null
}

export async function listRightsRecords(
  actor: SessionUser,
  input: ListRightsRecordsInput = {},
  client: DbClient = db,
): Promise<RightsRecordPage> {
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100)

  const items = await client.rightsRecord.findMany({
    where: {
      ...(hasStaffRole(actor, 'SUPPORT') ? {} : partyPredicate(actor.id)),
      ...(input.kind ? { kind: input.kind } : {}),
      ...(input.trackId ? { licence: { trackId: input.trackId } } : {}),
      ...(input.projectId ? { projectId: input.projectId } : {}),
    },
    include: rightsRecordInclude,
    orderBy: [{ sequence: 'desc' }],
    take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  })

  const hasMore = items.length > limit
  const page = hasMore ? items.slice(0, limit) : items
  return { items: page, nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null }
}
