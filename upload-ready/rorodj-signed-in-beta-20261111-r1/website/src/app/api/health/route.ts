import { NextResponse } from 'next/server'
import { db } from '@/lib/db'

/**
 * Liveness and readiness probe.
 *
 * Checks the database round-trips rather than just returning 200: a process
 * that is up but cannot reach Postgres serves errors on every page, and a host
 * that keeps routing traffic to it is worse than one that restarts it.
 *
 * Deliberately unauthenticated and deliberately terse — it reports whether the
 * dependency answers, never version numbers, counts or connection strings.
 */
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET() {
  try {
    await db.$queryRaw`SELECT 1`
    return NextResponse.json({ status: 'ok' }, { headers: { 'cache-control': 'no-store' } })
  } catch {
    return NextResponse.json(
      { status: 'degraded' },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    )
  }
}
