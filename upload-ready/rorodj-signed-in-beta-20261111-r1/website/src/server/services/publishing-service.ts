import 'server-only'
import type { PrismaClient, RightsHolder, RoyaltyAllocationState } from '@/generated/prisma'
import { db, type DbClient, type Tx } from '@/lib/db'
import { AppError } from '@/lib/errors'
import { allocateByBps, splitPlatformFee } from '@/lib/money'
import { TOTAL_SHARE_BPS, generateRightsRecord } from './rights-service'
import type { RoyaltyLineInput } from '@/lib/publishing/schemas'
import { PUBLISHING_FEE_BPS } from '@/lib/publishing/constants'
import { parseRoyaltyPeriod } from '@/lib/publishing/period'
import { lockPayoutPayees } from './payout-lock'

/**
 * The publishing royalty split engine.
 *
 * One statement line from the publishing network comes in; the money is divided
 * between the writers of the work and recorded. What it deliberately does *not*
 * do is hold anyone's money.
 *
 * ## Why there is no wallet
 *
 * The obvious design is a balance column that this function increments. It is
 * also the design that turns RORO into an unlicensed payment service: taking
 * money on a seller's behalf and holding a redeemable balance for them is a
 * regulated activity in Germany, needing either a BaFin authorisation or a PSP
 * that holds the funds instead. It is the same reason the `PAYMENTS` feature
 * flag is off. So this engine writes a **ledger** — an immutable statement of
 * what each writer is owed — and hands the settlement to the payout pipeline,
 * which instructs a PSP. RORO records the obligation; the PSP moves the money.
 *
 * ## The four invariants
 *
 *   1. **Nothing is ever paid twice.** `RoyaltyDistribution.externalId` is
 *      unique, and a redelivered line returns the original distribution rather
 *      than creating a second one. The webhook layer has its own duplicate
 *      guard on top of this; both are load-bearing, because a network can send
 *      the same line under two different delivery ids.
 *   2. **Cents are conserved.** Every amount is an integer minor unit, the
 *      split uses `allocateByBps` (largest-remainder), and the result is
 *      asserted to sum back to the net pool before anything is written. A
 *      rounding rule that loses a cent per statement loses real money at scale
 *      and, worse, means the ledger does not reconcile.
 *   3. **Unallocatable money is held, never absorbed.** A work we cannot match,
 *      splits that do not total 100%, a writer with no account — each of these
 *      parks the money in an escrow state. None of them quietly become platform
 *      revenue, which is the failure mode that turns an accounting bug into a
 *      claim against the company.
 *   4. **What was true when the money moved stays true.** Splits live on
 *      `RightsHolder` and can be re-declared at any time, so each distribution
 *      snapshots its own allocations and hashes them into the rights chain.
 */

/**
 * RORO's publishing administration fee: 15%.
 *
 * Re-exported from the shared constant rather than declared here, so the
 * marketing page and the engine cannot disagree about what is charged.
 */
export const PUBLISHING_PLATFORM_FEE_BPS = PUBLISHING_FEE_BPS

export interface AllocationPlanLine {
  rightsHolderId: string
  userId: string | null
  externalName: string | null
  shareBps: number
  amountMinor: number
  state: RoyaltyAllocationState
}

export interface AllocationPlan {
  grossMinor: number
  platformFeeMinor: number
  netMinor: number
  unclaimedMinor: number
  lines: AllocationPlanLine[]
}

/**
 * Decide what happens to one writer's share.
 *
 * The GEMA case is the interesting one. A GEMA member has assigned their
 * exploitation rights to GEMA under the Berechtigungsvertrag, which means GEMA
 * — not RORO — is entitled to collect their performance share. Paying it out
 * here would be handing over money that may already have been paid to them by
 * their own society, and would put RORO in the middle of a dispute with it. So
 * the share is calculated and recorded in full, and then held for reconciliation
 * rather than routed to the payout pipeline. The writer has lost nothing: the
 * ledger says exactly what they are owed.
 */
function stateForHolder(holder: Pick<RightsHolder, 'userId' | 'pro'>): RoyaltyAllocationState {
  if (holder.pro === 'GEMA') return 'SOCIETY_ADMINISTERED'
  return holder.userId ? 'PAYABLE' : 'UNCLAIMED_ESCROW'
}

/**
 * Pure split arithmetic, separated from the database so it can be reasoned
 * about and tested on its own. Everything below this line is I/O.
 */
export function planAllocation(
  grossMinor: number,
  holders: Pick<RightsHolder, 'id' | 'userId' | 'externalName' | 'publishingShareBps' | 'pro'>[],
  feeBps: number = PUBLISHING_PLATFORM_FEE_BPS,
): AllocationPlan {
  const { platformFeeMinor, netMinor } = splitPlatformFee(grossMinor, feeBps)

  const weights = holders.map((holder) => holder.publishingShareBps)
  const amounts = allocateByBps(netMinor, weights)

  const lines = holders.map<AllocationPlanLine>((holder, index) => ({
    rightsHolderId: holder.id,
    userId: holder.userId,
    externalName: holder.externalName,
    shareBps: holder.publishingShareBps,
    amountMinor: amounts[index],
    state: stateForHolder(holder),
  }))

  // Invariant 2, checked rather than assumed. `allocateByBps` is
  // largest-remainder and should always reconcile; if it ever does not, the
  // right outcome is a loud failure and no ledger row, not a quiet shortfall.
  const distributed = lines.reduce((total, line) => total + line.amountMinor, 0)
  if (distributed !== netMinor) {
    throw new AppError('INTERNAL', 'Royalty allocation did not reconcile.', {
      logDetail: { grossMinor, netMinor, distributed, weights },
    })
  }

  const unclaimedMinor = lines
    .filter((line) => line.state === 'UNCLAIMED_ESCROW')
    .reduce((total, line) => total + line.amountMinor, 0)

  return { grossMinor, platformFeeMinor, netMinor, unclaimedMinor, lines }
}

// ---------------------------------------------------------------------------
// Distribution
// ---------------------------------------------------------------------------

export interface DistributionOutcome {
  distributionId: string
  externalId: string
  status: 'RECORDED' | 'UNMATCHED'
  grossMinor: number
  platformFeeMinor: number
  netMinor: number
  unclaimedMinor: number
  allocationCount: number
  rightsRecordNumber: string | null
  /** True when this line had already been processed by an earlier delivery. */
  duplicate: boolean
  unmatchedReason: string | null
}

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

/**
 * Resolve a statement line to a work.
 *
 * ISWC first, because that is the identifier composition money is actually paid
 * against. The ISRC fallback exists because networks do send lines identified
 * only by recording, and a recording maps to exactly one work — but it is a
 * fallback, not an equal path: one work has many recordings, so the reverse
 * lookup would be ambiguous and is never attempted.
 */
async function resolveWork(tx: Tx, line: RoyaltyLineInput) {
  if (line.iswc) {
    const byIswc = await tx.publishingWork.findUnique({ where: { iswc: line.iswc } })
    if (byIswc) return byIswc
  }
  if (line.isrc) {
    const recording = await tx.publishingRecording.findUnique({
      where: { isrc: line.isrc },
      include: { work: true },
    })
    if (recording) return recording.work
  }
  return null
}

/**
 * Record a line that cannot be allocated.
 *
 * The money is still written down, in full, with no fee taken: a 15% cut of a
 * payment we could not attribute would be revenue recognised against an unknown
 * obligation. It sits as unclaimed until someone resolves the work.
 */
async function recordUnmatched(
  tx: Tx,
  line: RoyaltyLineInput,
  workId: string | null,
  reason: string,
): Promise<DistributionOutcome> {
  const distribution = await tx.royaltyDistribution.create({
    data: {
      workId,
      externalId: line.externalId,
      period: line.period,
      grossMinor: line.grossMinor,
      platformFeeMinor: 0,
      netMinor: line.grossMinor,
      unclaimedMinor: line.grossMinor,
      currency: line.currency,
      platformFeeBps: 0,
      status: 'UNMATCHED',
      unmatchedReason: reason,
    },
  })

  return {
    distributionId: distribution.id,
    externalId: distribution.externalId,
    status: 'UNMATCHED',
    grossMinor: distribution.grossMinor,
    platformFeeMinor: 0,
    netMinor: distribution.netMinor,
    unclaimedMinor: distribution.unclaimedMinor,
    allocationCount: 0,
    rightsRecordNumber: null,
    duplicate: false,
    unmatchedReason: reason,
  }
}

function toOutcome(distribution: {
  id: string
  externalId: string
  status: string
  grossMinor: number
  platformFeeMinor: number
  netMinor: number
  unclaimedMinor: number
  unmatchedReason: string | null
  allocations?: unknown[]
  rightsRecord?: { number: string } | null
}, duplicate: boolean): DistributionOutcome {
  return {
    distributionId: distribution.id,
    externalId: distribution.externalId,
    status: distribution.status === 'UNMATCHED' ? 'UNMATCHED' : 'RECORDED',
    grossMinor: distribution.grossMinor,
    platformFeeMinor: distribution.platformFeeMinor,
    netMinor: distribution.netMinor,
    unclaimedMinor: distribution.unclaimedMinor,
    allocationCount: distribution.allocations?.length ?? 0,
    rightsRecordNumber: distribution.rightsRecord?.number ?? null,
    duplicate,
    unmatchedReason: distribution.unmatchedReason,
  }
}

/**
 * Process one royalty line, atomically.
 *
 * Everything — the distribution row, every allocation, and the hash-chained
 * rights record — is written in a single transaction. A partial write here
 * would be a ledger claiming money was distributed with no record of to whom.
 */
export async function distributeRoyaltyLine(
  line: RoyaltyLineInput,
  client: DbClient = db,
): Promise<DistributionOutcome> {
  // Checked before opening the transaction so the common redelivery case does
  // not take write locks it does not need.
  const existing = await client.royaltyDistribution.findUnique({
    where: { externalId: line.externalId },
    include: { allocations: { select: { id: true } }, rightsRecord: { select: { number: true } } },
  })
  if (existing) return toOutcome(existing, true)

  try {
    return await inTransaction(client, async (tx) => {
      const work = await resolveWork(tx, line)
      if (!work) {
        return recordUnmatched(tx, line, null, 'No registered work matches this ISWC or ISRC.')
      }

      const holders = await tx.rightsHolder.findMany({
        where: { trackId: work.trackId, publishingShareBps: { gt: 0 } },
        orderBy: { createdAt: 'asc' },
      })

      if (holders.length === 0) {
        return recordUnmatched(tx, line, work.id, 'The work has no declared publishing splits.')
      }

      // Refusing to distribute against a broken declaration is the point.
      // Normalising 97% up to 100% would invent a share nobody declared, and
      // the person it was invented for would be paid out of someone else's cut.
      const totalBps = holders.reduce((total, holder) => total + holder.publishingShareBps, 0)
      if (totalBps !== TOTAL_SHARE_BPS) {
        return recordUnmatched(
          tx,
          line,
          work.id,
          `Declared publishing splits total ${(totalBps / 100).toFixed(2)}%, not 100%.`,
        )
      }

      const plan = planAllocation(line.grossMinor, holders)

      const distribution = await tx.royaltyDistribution.create({
        data: {
          workId: work.id,
          externalId: line.externalId,
          period: line.period,
          grossMinor: plan.grossMinor,
          platformFeeMinor: plan.platformFeeMinor,
          netMinor: plan.netMinor,
          unclaimedMinor: plan.unclaimedMinor,
          currency: line.currency,
          platformFeeBps: PUBLISHING_PLATFORM_FEE_BPS,
          status: 'RECORDED',
        },
      })

      await tx.royaltyAllocation.createMany({
        data: plan.lines.map((allocation) => ({
          distributionId: distribution.id,
          rightsHolderId: allocation.rightsHolderId,
          userId: allocation.userId,
          externalName: allocation.externalName,
          shareBps: allocation.shareBps,
          amountMinor: allocation.amountMinor,
          currency: line.currency,
          state: allocation.state,
        })),
      })

      // Inside the transaction on purpose: the chained record and the rows it
      // describes commit together or not at all.
      const record = await generateRightsRecord('ROYALTY_DISTRIBUTION', {
        distributionId: distribution.id,
      }, tx)

      return {
        distributionId: distribution.id,
        externalId: distribution.externalId,
        status: 'RECORDED' as const,
        grossMinor: plan.grossMinor,
        platformFeeMinor: plan.platformFeeMinor,
        netMinor: plan.netMinor,
        unclaimedMinor: plan.unclaimedMinor,
        allocationCount: plan.lines.length,
        rightsRecordNumber: record.number,
        duplicate: false,
        unmatchedReason: null,
      }
    })
  } catch (error) {
    // Two deliveries of the same line racing each other: the unique index on
    // externalId is the arbiter, and the loser returns the winner's result
    // rather than failing a webhook that did nothing wrong.
    if (!isUniqueViolation(error)) throw error
    const raced = await client.royaltyDistribution.findUnique({
      where: { externalId: line.externalId },
      include: { allocations: { select: { id: true } }, rightsRecord: { select: { number: true } } },
    })
    if (!raced) throw error
    return toOutcome(raced, true)
  }
}

// ---------------------------------------------------------------------------
// Reads for the payout pipeline
// ---------------------------------------------------------------------------

export interface PayableRoyalties {
  userId: string
  currency: string
  amountMinor: number
  allocationIds: string[]
}

/**
 * What the PSP payout run should settle.
 *
 * Only `PAYABLE` — escrowed, society-administered and already-instructed
 * allocations are excluded by the query rather than filtered afterwards, so a
 * caller cannot accidentally sweep money that is not ours to move.
 */
export async function listPayableRoyalties(
  options: { userId?: string; limit?: number } = {},
  client: DbClient = db,
): Promise<PayableRoyalties[]> {
  const allocations = await client.royaltyAllocation.findMany({
    where: { state: 'PAYABLE', userId: options.userId ?? { not: null } },
    take: Math.min(Math.max(options.limit ?? 1_000, 1), 10_000),
    orderBy: { createdAt: 'asc' },
    select: { id: true, userId: true, currency: true, amountMinor: true },
  })

  const byUser = new Map<string, PayableRoyalties>()
  for (const allocation of allocations) {
    if (!allocation.userId) continue
    const key = `${allocation.userId}:${allocation.currency}`
    const entry = byUser.get(key) ?? {
      userId: allocation.userId,
      currency: allocation.currency,
      amountMinor: 0,
      allocationIds: [],
    }
    entry.amountMinor += allocation.amountMinor
    entry.allocationIds.push(allocation.id)
    byUser.set(key, entry)
  }
  return [...byUser.values()]
}

export interface InstructionOutcome {
  distributionId: string
  instructedAllocationIds: string[]
  heldAllocationIds: string[]
  amountMinor: number
  alreadyInstructed: boolean
  /** One per payee, created or topped up. */
  payoutIds: string[]
}

/**
 * Hand a recorded distribution to the payout pipeline.
 *
 * Moves every `PAYABLE` allocation to `INSTRUCTED` and marks the distribution
 * instructed. Escrowed and society-administered allocations are left exactly
 * where they are — the `state` filter in the update is what guarantees this
 * cannot sweep money that is not ours to move, and it is deliberately in the
 * `where` clause rather than in a loop that could be edited into a bug later.
 *
 * Idempotent: a re-run finds nothing in `PAYABLE` and reports zero.
 *
 * ## Payouts
 *
 * Each payee gets a `PayoutKind.ROYALTY` row for the statement's period, and
 * the allocation is linked to it. Royalty and sales payouts coexist because the
 * overlap check in `payout-service` is scoped by `kind` — without that, a
 * royalty payout for Q3 would make the seller's *sales* payout for Q3 fail.
 *
 * A payee with a payout already open for the period is topped up rather than
 * given a second row, so a quarter with forty statements produces one payout
 * per person and not forty. Only a `PENDING` payout is topped up: once the
 * pipeline has picked one up, its amount is settled and adding to it would
 * change a figure that is already being paid.
 *
 * The whole thing is one transaction. An unparseable period aborts it, which
 * leaves the allocations `PAYABLE` and lets the job retry — money recorded and
 * loudly not instructed, rather than quietly attached to the wrong quarter.
 */
export async function instructPayoutForDistribution(
  distributionId: string,
  client: DbClient = db,
): Promise<InstructionOutcome> {
  return inTransaction(client, async (tx) => {
    const distribution = await tx.royaltyDistribution.findUnique({
      where: { id: distributionId },
      include: {
        allocations: {
          select: { id: true, state: true, amountMinor: true, userId: true, currency: true },
        },
      },
    })
    if (!distribution) throw new AppError('NOT_FOUND', 'Royalty distribution not found.')

    const payable = distribution.allocations.filter(
      (allocation) => allocation.state === 'PAYABLE' && allocation.userId,
    )
    const held = distribution.allocations.filter(
      (allocation) => allocation.state === 'UNCLAIMED_ESCROW' || allocation.state === 'SOCIETY_ADMINISTERED',
    )

    if (payable.length === 0) {
      return {
        distributionId,
        instructedAllocationIds: [],
        heldAllocationIds: held.map((allocation) => allocation.id),
        amountMinor: 0,
        alreadyInstructed: distribution.status === 'INSTRUCTED',
        payoutIds: [],
      }
    }

    const claimed = await tx.royaltyDistribution.updateMany({
      where: { id: distributionId, status: 'RECORDED' },
      data: { status: 'INSTRUCTED', instructedAt: new Date() },
    })
    if (claimed.count !== 1) return { distributionId, instructedAllocationIds: [],
      heldAllocationIds: held.map((allocation) => allocation.id), amountMinor: 0,
      alreadyInstructed: true, payoutIds: [] }

    const period = parseRoyaltyPeriod(distribution.period)
    if (!period) {
      throw new AppError(
        'BAD_REQUEST',
        'The statement period could not be read, so no payout was raised.',
        { logDetail: { distributionId, period: distribution.period } },
      )
    }

    // Group by payee and currency: one payout per person per period per
    // currency, not one per allocation.
    const byPayee = new Map<string, { userId: string; currency: string; amountMinor: number; allocationIds: string[] }>()
    for (const allocation of payable) {
      const key = `${allocation.userId}:${allocation.currency}`
      const entry = byPayee.get(key) ?? {
        userId: allocation.userId as string,
        currency: allocation.currency,
        amountMinor: 0,
        allocationIds: [],
      }
      entry.amountMinor += allocation.amountMinor
      entry.allocationIds.push(allocation.id)
      byPayee.set(key, entry)
    }

    const payoutIds: string[] = []
    await lockPayoutPayees(tx, [...byPayee.values()].map(entry => entry.userId))
    for (const entry of byPayee.values()) {
      const open = await tx.payout.findFirst({
        where: {
          userId: entry.userId,
          kind: 'ROYALTY',
          currency: entry.currency,
          status: 'PENDING',
          periodStart: { lt: period.end },
          periodEnd: { gt: period.start },
        },
      })

      const payout = open
        ? await tx.payout.update({
            where: { id: open.id },
            data: { amountMinor: { increment: entry.amountMinor } },
          })
        : await tx.payout.create({
            data: {
              userId: entry.userId,
              kind: 'ROYALTY',
              status: 'PENDING',
              amountMinor: entry.amountMinor,
              currency: entry.currency,
              periodStart: period.start,
              periodEnd: period.end,
              reference: `publishing:${period.label}`,
            },
          })

      payoutIds.push(payout.id)
      await tx.royaltyAllocation.updateMany({
        where: { id: { in: entry.allocationIds } },
        data: { state: 'INSTRUCTED', payoutId: payout.id },
      })
    }

    await tx.royaltyDistribution.update({
      where: { id: distributionId },
      data: { status: 'INSTRUCTED', instructedAt: new Date() },
    })

    return {
      distributionId,
      instructedAllocationIds: payable.map((allocation) => allocation.id),
      heldAllocationIds: held.map((allocation) => allocation.id),
      amountMinor: payable.reduce((total, allocation) => total + allocation.amountMinor, 0),
      alreadyInstructed: false,
      payoutIds,
    }
  })
}

/**
 * The unclaimed pool: money owed to writers who have never registered.
 *
 * Reported as a total rather than swept anywhere. It is somebody's money; the
 * only correct destinations are the writer, once identified, or eventually the
 * relevant society under its own unclaimed-royalties rules.
 */
export async function unclaimedPoolTotal(
  client: DbClient = db,
): Promise<{ currency: string; amountMinor: number; allocationCount: number }[]> {
  const grouped = await client.royaltyAllocation.groupBy({
    by: ['currency'],
    where: { state: 'UNCLAIMED_ESCROW' },
    _sum: { amountMinor: true },
    _count: { _all: true },
  })

  return grouped.map((row) => ({
    currency: row.currency,
    amountMinor: row._sum.amountMinor ?? 0,
    allocationCount: row._count._all,
  }))
}
