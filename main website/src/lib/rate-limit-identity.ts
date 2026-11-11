import 'server-only'
import { isIP } from 'node:net'
import { headers } from 'next/headers'
import { getAuth } from './auth'
import { pseudonymise } from './crypto'
import { getEnv } from './env'

/** Production ingress MUST overwrite this header and be the only path to Next.
 * Missing ingress identity shares a conservative budget; user-agent and arbitrary
 * forwarded headers never create new production budgets. */
export function rateAddress(headerList: Pick<Headers, 'get'>, production: boolean): string {
  const trusted = headerList.get('x-roro-client-ip')?.trim()
  if (trusted && isIP(trusted)) return trusted
  if (!production) {
    const local = headerList.get('x-forwarded-for')?.split(',')[0]?.trim()
    if (local && isIP(local)) return local
  }
  return 'unverified-client'
}

export async function rateLimitVisitorKey(): Promise<string> {
  const auth = await getAuth()
  if (auth) return `u:${auth.user.id}`
  return `a:${pseudonymise('rate-client', rateAddress(await headers(), getEnv().isProduction))}`
}
