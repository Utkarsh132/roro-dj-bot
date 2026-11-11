import type { ReactNode } from 'react'
import { getCurrentUser, requireStaff, type SessionUser } from '@/lib/auth'
import type { StaffRole } from '@/generated/prisma'
import { AccessNotice, PageHeader, Shell } from '@/components/dashboard/shell'

/**
 * The gate on every admin page.
 *
 * `requireStaff()` is the authority — it is called on each page, not once in a
 * layout, so a page can never be reached with a stale gate. Its refusal is
 * turned into a rendered explanation rather than an unhandled throw: a visitor
 * who is not staff should be told plainly, and must never see the tooling
 * behind it, not even a skeleton of it.
 */
export type StaffGate = { ok: true; user: SessionUser } | { ok: false; refusal: ReactNode }

export async function staffGate(title: string, ...roles: StaffRole[]): Promise<StaffGate> {
  const visitor = await getCurrentUser()

  if (!visitor) {
    return {
      ok: false,
      refusal: (
        <Shell>
          <PageHeader title={title} />
          <AccessNotice
            title="Sign in required"
            description="RORO admin is restricted to staff accounts. Nothing on this page is readable while signed out."
            primaryHref="/signin"
            primaryLabel="Sign in"
            secondaryHref="/"
            secondaryLabel="Back to RORO"
          />
        </Shell>
      ),
    }
  }

  try {
    const user = await requireStaff(...roles)
    return { ok: true, user }
  } catch {
    return {
      ok: false,
      refusal: (
        <Shell>
          <PageHeader title={title} />
          <AccessNotice
            title="This area is restricted to RORO staff"
            description={
              roles.length > 0
                ? `You are signed in as @${visitor.handleDisplay}, which does not hold the ${roles.join(' or ')} role this page requires. No user records, reports or disputes are loaded for this request.`
                : `You are signed in as @${visitor.handleDisplay}, which is not a staff account. No user records, reports or disputes are loaded for this request.`
            }
            primaryHref="/"
            primaryLabel="Back to RORO"
          />
        </Shell>
      ),
    }
  }
}

const NAV = [
  { id: 'overview', label: 'Users', href: '/admin' },
  { id: 'metrics', label: 'Metrics', href: '/admin/metrics' },
  { id: 'finance', label: 'Finance', href: '/admin/finance' },
  { id: 'reports', label: 'Report queue', href: '/admin/reports' },
  { id: 'events', label: 'Event queue', href: '/admin/events' },
  { id: 'copyright', label: 'Copyright', href: '/admin/copyright' },
  { id: 'disputes', label: 'Disputes', href: '/admin/disputes' },
  { id: 'flags', label: 'Feature flags', href: '/admin/flags' },
  { id: 'audit', label: 'Audit trail', href: '/admin/audit' },
]

export function adminNav(): Array<{ id: string; label: string; href: string }> {
  return NAV
}
