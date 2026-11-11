import 'server-only'
import { db, Prisma, type DbClient } from '@/lib/db'
import { COPILOT_FLAG, grantKey } from '@/lib/dj-copilot-access'

export type CopilotPolicyAction = 'grant' | 'withdraw' | 'enable' | 'disable'
export type CopilotPolicyChange = { action: CopilotPolicyAction; userId?: string; execute?: boolean }

/** Operator-only service; no browser/API route exposes this function. A grant
 * names an existing immutable ID and never creates or relabels an account.
 * The CLI defaults to review and separately enforces its local DB boundary. */
export async function changeCopilotPolicy(input: CopilotPolicyChange, client: DbClient = db) {
  if (!['grant', 'withdraw', 'enable', 'disable'].includes(input.action)) throw new Error('Unknown policy action')
  const membership = input.action === 'grant' || input.action === 'withdraw'
  if (membership !== Boolean(input.userId)) throw new Error('Membership actions require one immutable website user ID')
  const key = membership ? grantKey(input.userId!) : COPILOT_FLAG
  const enabled = input.action === 'grant' || input.action === 'enable'
  const description = membership ? 'Explicit DJ Copilot beta approval for an existing immutable website identity.'
    : 'Independent DJ Copilot availability; website accounts and other features are unaffected.'
  const apply = async (tx: DbClient) => {
    if (membership) {
      const user = await tx.user.findUnique({ where: { id: input.userId! },
        select: { id: true, status: true, deletedAt: true, emailVerifiedAt: true } })
      if (!user) throw new Error('Existing website user ID not found')
      if (enabled && (user.status !== 'ACTIVE' || user.deletedAt || !user.emailVerifiedAt)) {
        throw new Error('Beta approval requires an active, verified existing account')
      }
      if (input.execute && enabled) {
        // Recheck under a row lock so a concurrently completed suspension or
        // deactivation cannot be overwritten by a stale operator review.
        const stillActive = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT "id" FROM "User"
          WHERE "id" = ${user.id} AND "status" = 'ACTIVE' AND "deletedAt" IS NULL
            AND "emailVerifiedAt" IS NOT NULL FOR SHARE`)
        if (stillActive.length !== 1) throw new Error('Account eligibility changed; review again')
      }
    }
    const current = await tx.featureFlag.findUnique({ where: { key }, select: { isEnabled: true, rolloutPercent: true } })
    if (input.execute) await tx.featureFlag.upsert({ where: { key }, create: { key, description, isEnabled: enabled,
      rolloutPercent: enabled ? 100 : 0 }, update: { isEnabled: enabled, rolloutPercent: enabled ? 100 : 0 } })
    return { action: input.action, executed: Boolean(input.execute), previous: current,
      desired: { isEnabled: enabled, rolloutPercent: enabled ? 100 : 0 }, account_created: false }
  }
  if (input.execute && '$transaction' in client) return client.$transaction(apply)
  return apply(client)
}
