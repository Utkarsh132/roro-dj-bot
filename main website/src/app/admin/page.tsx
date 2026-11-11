import Link from 'next/link'
import type { Metadata } from 'next'
import { db } from '@/lib/db'
import { Stat } from '@/components/ui'
import { StatusBadge } from '@/components/dashboard/status-badge'
import {
  PageHeader,
  Panel,
  PrivacyNote,
  SectionNav,
  Shell,
  first,
} from '@/components/dashboard/shell'
import { COPYRIGHT_OPEN_STATUSES } from '@/components/admin/copyright-workflow'
import { adminNav, staffGate } from './guard'

/** The staff surfaces, with a sentence each so a new colleague can pick one. */
const QUEUE_LINKS = [
  {
    href: '/admin/metrics',
    label: 'Business metrics',
    description: 'GMV, take rate, signups and the signup → purchase funnel.',
  },
  {
    href: '/admin/finance',
    label: 'Finance',
    description: 'Fees, releasable earnings, payouts and the webhook log.',
  },
  {
    href: '/admin/copyright',
    label: 'Copyright cases',
    description: 'Notices filed against tracks, and the decisions on them.',
  },
  {
    href: '/admin/flags',
    label: 'Feature flags',
    description: 'Release switches and rollout percentages. Admin only.',
  },
  {
    href: '/admin/reports',
    label: 'Report queue',
    description: 'Content and account reports raised by users.',
  },
  {
    href: '/admin/disputes',
    label: 'Disputes',
    description: 'Order disputes waiting on a staff decision.',
  },
  {
    href: '/admin/audit',
    label: 'Audit trail',
    description: 'Who changed what, when, and the reason they gave.',
  },
]

export const metadata: Metadata = {
  title: 'Admin',
  description: 'RORO staff tooling.',
}

export const dynamic = 'force-dynamic'

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function count(value: number): string {
  return value.toLocaleString('en-GB')
}

function dateLabel(value: Date | null): string {
  return value ? value.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'
}

export default async function AdminHomePage({ searchParams }: PageProps) {
  const gate = await staffGate('Admin')
  if (!gate.ok) return gate.refusal

  const params = await searchParams
  const query = (first(params.q) ?? '').trim()

  // Read the clock once so every count in this batch measures the same instant.
  // The purity rule targets client renders, which may run repeatedly; this is a
  // server component rendering once per request, where reading the clock is the
  // only way to express "the last seven days".
  // eslint-disable-next-line react-hooks/purity -- server component, one render per request
  const auditWindowStart = new Date(Date.now() - 7 * 86_400_000)

  const [
    openReports,
    openDisputes,
    userCount,
    recentAudit,
    openCopyright,
    failedWebhooks,
    pendingPayouts,
    takenDownTracks,
    users,
  ] = await Promise.all([
    db.moderationReport.count({ where: { status: { in: ['OPEN', 'REVIEWING'] } } }),
    db.dispute.count({ where: { status: { in: ['OPEN', 'UNDER_REVIEW', 'AWAITING_RESPONSE'] } } }),
    db.user.count({ where: { deletedAt: null } }),
    db.auditLog.count({ where: { createdAt: { gte: auditWindowStart } } }),
    db.copyrightReport.count({ where: { status: { in: [...COPYRIGHT_OPEN_STATUSES] } } }),
    // FAILED, not "not processed": a row still in RECEIVED or PROCESSING may be
    // seconds old and mid-flight, and counting it as a problem would make this
    // number cry wolf.
    db.webhookEvent.count({ where: { status: 'FAILED' } }),
    db.payout.count({ where: { status: { in: ['PENDING', 'PROCESSING'] } } }),
    db.track.count({ where: { status: 'TAKEN_DOWN', deletedAt: null } }),
    query.length >= 2
      ? db.user.findMany({
          where: {
            deletedAt: null,
            OR: [
              { handle: { contains: query.toLowerCase().replace(/^@/, '') } },
              { displayName: { contains: query, mode: 'insensitive' } },
            ],
          },
          select: {
            id: true,
            handle: true,
            handleDisplay: true,
            displayName: true,
            role: true,
            staffRole: true,
            status: true,
            emailVerifiedAt: true,
            createdAt: true,
            trackCount: true,
            followerCount: true,
          },
          orderBy: { createdAt: 'desc' },
          take: 25,
        })
      : Promise.resolve([]),
  ])

  return (
    <Shell wide>
      <PageHeader
        title="Admin"
        description={`Signed in as @${gate.user.handleDisplay} (${gate.user.staffRole?.toLowerCase() ?? 'staff'}). Every state change made here is written to the audit trail with your name and your stated reason.`}
      />
      <SectionNav items={adminNav()} current="overview" />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Reports awaiting review" value={count(openReports)} hint="Open or reviewing" />
        <Stat label="Live disputes" value={count(openDisputes)} hint="Open, under review or awaiting a response" />
        <Stat label="Accounts" value={count(userCount)} hint="Not deleted" />
        <Stat label="Audit entries, 7 days" value={count(recentAudit)} />
      </div>

      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Open copyright cases" value={count(openCopyright)} hint="Submitted, under review or awaiting a counter" />
        <Stat label="Failed webhooks" value={count(failedWebhooks)} hint="Retryable; the provider will redeliver" />
        <Stat label="Payouts awaiting payment" value={count(pendingPayouts)} hint="Pending or processing" />
        <Stat label="Tracks taken down" value={count(takenDownTracks)} hint="Currently removed from the marketplace" />
      </div>

      <div className="mt-6">
        <Panel title="Where to go" description="Each queue is a place work waits. The counts above say how much.">
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {QUEUE_LINKS.map((item) => (
              <li key={item.href}>
                <Link
                  href={item.href}
                  className="block rounded-[var(--radius-control)] border p-3"
                  style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-base)' }}
                >
                  <span className="block text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {item.label}
                  </span>
                  <span className="mt-0.5 block text-xs" style={{ color: 'var(--text-muted)' }}>
                    {item.description}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
      </div>

      <div className="mt-4">
        <Panel
          title="Find an account"
          description="Search by handle or display name. At least two characters."
        >
          <form method="get" action="/admin" className="flex flex-wrap gap-2">
            <label htmlFor="admin-user-search" className="visually-hidden">
              Handle or display name
            </label>
            <input
              id="admin-user-search"
              name="q"
              defaultValue={query}
              placeholder="novasound"
              className="h-10 min-w-0 flex-1 rounded-[var(--radius-control)] border px-3 text-sm"
              style={{
                borderColor: 'var(--border-subtle)',
                backgroundColor: 'var(--surface-base)',
                color: 'var(--text-primary)',
              }}
            />
            <button
              type="submit"
              className="inline-flex h-10 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
            >
              Search
            </button>
          </form>

          {query.length > 0 && query.length < 2 ? (
            <p className="mt-3 text-sm" style={{ color: 'var(--text-muted)' }}>
              Type at least two characters.
            </p>
          ) : null}

          {query.length >= 2 ? (
            users.length === 0 ? (
              <p className="mt-4 text-sm" style={{ color: 'var(--text-muted)' }}>
                No account matches “{query}”.
              </p>
            ) : (
              <div className="scroll-x mt-4">
                <table className="w-full min-w-[46rem] text-left text-sm">
                  <thead>
                    <tr style={{ color: 'var(--text-muted)' }}>
                      <th scope="col" className="pb-2 text-xs font-medium">Account</th>
                      <th scope="col" className="pb-2 text-xs font-medium">Role</th>
                      <th scope="col" className="pb-2 text-xs font-medium">Status</th>
                      <th scope="col" className="pb-2 text-xs font-medium">Email verified</th>
                      <th scope="col" className="pb-2 text-xs font-medium">Joined</th>
                      <th scope="col" className="pb-2 text-xs font-medium">Tracks</th>
                    </tr>
                  </thead>
                  <tbody>
                    {users.map((user) => (
                      <tr key={user.id} className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                        <th scope="row" className="py-2 pr-4 font-normal">
                          <Link href={`/admin/users/${user.id}`} className="underline" style={{ color: 'var(--text-primary)' }}>
                            {user.displayName}
                          </Link>
                          <span className="block text-xs" style={{ color: 'var(--text-muted)' }}>
                            @{user.handleDisplay}
                          </span>
                        </th>
                        <td className="py-2 pr-4" style={{ color: 'var(--text-secondary)' }}>
                          {user.role.toLowerCase()}
                          {user.staffRole ? ` · ${user.staffRole.toLowerCase()}` : ''}
                        </td>
                        <td className="py-2 pr-4"><StatusBadge status={user.status} /></td>
                        <td className="py-2 pr-4" style={{ color: 'var(--text-secondary)' }}>
                          {user.emailVerifiedAt ? dateLabel(user.emailVerifiedAt) : 'Not verified'}
                        </td>
                        <td className="py-2 pr-4 tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                          {dateLabel(user.createdAt)}
                        </td>
                        <td className="py-2 tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                          {count(user.trackCount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : null}

          <PrivacyNote>
            Search covers public identifiers only — handle and display name. Email addresses are not searchable and are
            not shown anywhere in this tooling; neither are message bodies or private project files.
          </PrivacyNote>
        </Panel>
      </div>
    </Shell>
  )
}
