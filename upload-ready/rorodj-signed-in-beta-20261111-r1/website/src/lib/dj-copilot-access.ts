import 'server-only'
import { db, type DbClient } from './db'
import { getEnv } from './env'

export const COPILOT_FLAG = 'DJ_COPILOT'
export const COPILOT_GRANT_PREFIX = 'DJ_COPILOT_BETA_USER:'
export type CopilotPolicy = { enabled: boolean; beta_required: boolean; approved: boolean }

export class CopilotAccessError extends Error {
  readonly status: number
  constructor(readonly code: 'copilot_disabled' | 'beta_not_approved') {
    super(code === 'copilot_disabled'
      ? 'DJ Copilot is temporarily disabled. Your website account and draft are retained.'
      : 'Your website account is signed in, but DJ Copilot beta access is not approved.')
    this.status = code === 'copilot_disabled' ? 503 : 403
  }
}

export function grantKey(userId: string): string {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(userId)) throw new Error('Invalid immutable website user ID')
  return COPILOT_GRANT_PREFIX + userId
}

/** Uncached authority, checked on entry, during streaming and before save.
 * Percentage rollout, forced feature flags, handles and email never grant beta
 * access. Missing rows fail closed in explicitly configured beta mode.
 */
export async function readCopilotPolicy(userId?: string, client: DbClient = db): Promise<CopilotPolicy> {
  const env = getEnv()
  if (!env.djCopilotEnabled) return { enabled: false, beta_required: env.djBetaMode, approved: false }
  const keys = [COPILOT_FLAG, ...(userId && env.djBetaMode ? [grantKey(userId)] : [])]
  const rows = await client.featureFlag.findMany({
    where: { key: { in: keys } }, select: { key: true, isEnabled: true, rolloutPercent: true },
  })
  if (rows.some(row => typeof row.isEnabled !== 'boolean' || !Number.isInteger(row.rolloutPercent)
      || row.rolloutPercent < 0 || row.rolloutPercent > 100)) throw new Error('Copilot policy unavailable')
  const global = rows.find(row => row.key === COPILOT_FLAG)
  const enabled = global ? global.isEnabled && global.rolloutPercent === 100 : !env.djBetaMode
  const grant = userId ? rows.find(row => row.key === grantKey(userId)) : undefined
  return { enabled, beta_required: env.djBetaMode,
    approved: !env.djBetaMode || !!(grant?.isEnabled && grant.rolloutPercent === 100) }
}

export function requireCopilotPolicy(policy: CopilotPolicy): void {
  if (!policy || ['enabled', 'beta_required', 'approved'].some(key =>
    typeof policy[key as keyof CopilotPolicy] !== 'boolean')) throw new Error('Copilot policy unavailable')
  if (!policy.enabled) throw new CopilotAccessError('copilot_disabled')
  if (!policy.approved) throw new CopilotAccessError('beta_not_approved')
}

export async function assertCopilotAccess(userId: string): Promise<void> {
  requireCopilotPolicy(await readCopilotPolicy(userId))
}
