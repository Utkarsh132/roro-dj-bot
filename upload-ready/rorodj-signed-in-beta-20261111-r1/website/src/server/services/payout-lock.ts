import 'server-only'
import { Prisma, type DbClient, type Tx } from '@/lib/db'
import { notFound } from '@/lib/errors'

export async function inPayoutTransaction<T>(client: DbClient, action: (tx: Tx) => Promise<T>): Promise<T> {
  if ('$transaction' in client && typeof client.$transaction === 'function') return client.$transaction(action)
  return action(client as Tx)
}

/** Serializes all payout creation, aggregation and settlement for a payee.
 * Sort all recipients before locking to prevent multi-payee deadlocks. The
 * existing User row supplies a durable lock without adding financial rows or
 * relying on process-local mutexes; callers retain it through commit.
 */
export async function lockPayoutPayees(tx: Tx, userIds: string[]): Promise<void> {
  const ids = [...new Set(userIds)].sort()
  if (!ids.length) return
  const found = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id" FROM "User" WHERE "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`)
  if (found.length !== ids.length) throw notFound('Payout recipient not found.')
}
