import Link from 'next/link'
import type { Metadata } from 'next'
import { db } from '@/lib/db'
import { listAuditTrail } from '@/server/services/audit-service'
import { EmptyState } from '@/components/ui'
import {
  PageHeader,
  Panel,
  PrivacyNote,
  SectionNav,
  Shell,
  first,
} from '@/components/dashboard/shell'
import { adminNav, staffGate } from '../guard'

export const metadata: Metadata = {
  title: 'Audit trail',
  description: 'Who changed what, when, and why.',
}

export const dynamic = 'force-dynamic'

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function dateTimeLabel(value: Date): string {
  return value.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function parseDate(value: string | undefined): Date | undefined {
  if (!value) return undefined
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? undefined : parsed
}

export default async function AdminAuditPage({ searchParams }: PageProps) {
  const gate = await staffGate('Audit trail')
  if (!gate.ok) return gate.refusal

  const params = await searchParams
  const action = first(params.action)
  const subjectType = first(params.subjectType)
  const subjectId = first(params.subjectId)
  const actorId = first(params.actorId)
  const from = parseDate(first(params.from))
  const to = parseDate(first(params.to))
  const cursor = first(params.cursor)

  const entries = await listAuditTrail(gate.user, {
    ...(action ? { action } : {}),
    ...(subjectType ? { subjectType } : {}),
    ...(subjectId ? { subjectId } : {}),
    ...(actorId ? { actorId } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(cursor ? { cursor } : {}),
    limit: 100,
  })

  const actorIds = [...new Set(entries.map((entry) => entry.actorId).filter((id): id is string => Boolean(id)))]
  const actors = await db.user.findMany({
    where: { id: { in: actorIds } },
    select: { id: true, handleDisplay: true },
  })
  const actorById = new Map(actors.map((actor) => [actor.id, actor.handleDisplay]))

  const inputStyle = {
    borderColor: 'var(--border-subtle)',
    backgroundColor: 'var(--surface-base)',
    color: 'var(--text-primary)',
  }

  return (
    <Shell wide>
      <PageHeader
        title="Audit trail"
        description="Every state change RORO records: who did it, to what, and the reason they gave. Reading the trail does not write to it."
      />
      <SectionNav items={adminNav()} current="audit" />

      <Panel title="Filters" description="All filters are exact matches, except the dates, which bound the range.">
        <form method="get" action="/admin/audit" className="grid gap-3 sm:grid-cols-3">
          <div className="grid gap-1">
            <label htmlFor="filter-action" className="text-xs" style={{ color: 'var(--text-muted)' }}>
              Action
            </label>
            <input id="filter-action" name="action" defaultValue={action ?? ''} placeholder="moderation.report.actioned"
              className="h-9 rounded-[var(--radius-control)] border px-3 text-sm" style={inputStyle} />
          </div>
          <div className="grid gap-1">
            <label htmlFor="filter-subject-type" className="text-xs" style={{ color: 'var(--text-muted)' }}>
              Subject type
            </label>
            <input id="filter-subject-type" name="subjectType" defaultValue={subjectType ?? ''} placeholder="Dispute"
              className="h-9 rounded-[var(--radius-control)] border px-3 text-sm" style={inputStyle} />
          </div>
          <div className="grid gap-1">
            <label htmlFor="filter-subject-id" className="text-xs" style={{ color: 'var(--text-muted)' }}>
              Subject id
            </label>
            <input id="filter-subject-id" name="subjectId" defaultValue={subjectId ?? ''}
              className="h-9 rounded-[var(--radius-control)] border px-3 text-sm font-mono" style={inputStyle} />
          </div>
          <div className="grid gap-1">
            <label htmlFor="filter-actor" className="text-xs" style={{ color: 'var(--text-muted)' }}>
              Actor id
            </label>
            <input id="filter-actor" name="actorId" defaultValue={actorId ?? ''}
              className="h-9 rounded-[var(--radius-control)] border px-3 text-sm font-mono" style={inputStyle} />
          </div>
          <div className="grid gap-1">
            <label htmlFor="filter-from" className="text-xs" style={{ color: 'var(--text-muted)' }}>
              From
            </label>
            <input id="filter-from" name="from" type="date" defaultValue={first(params.from) ?? ''}
              className="h-9 rounded-[var(--radius-control)] border px-3 text-sm" style={inputStyle} />
          </div>
          <div className="grid gap-1">
            <label htmlFor="filter-to" className="text-xs" style={{ color: 'var(--text-muted)' }}>
              To
            </label>
            <input id="filter-to" name="to" type="date" defaultValue={first(params.to) ?? ''}
              className="h-9 rounded-[var(--radius-control)] border px-3 text-sm" style={inputStyle} />
          </div>
          <div className="flex items-end gap-2 sm:col-span-3">
            <button
              type="submit"
              className="inline-flex h-9 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
            >
              Apply
            </button>
            <Link
              href="/admin/audit"
              className="inline-flex h-9 items-center rounded-[var(--radius-control)] border px-3 text-sm"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            >
              Clear
            </Link>
          </div>
        </form>
      </Panel>

      <div className="mt-4">
        {entries.length === 0 ? (
          <div
            className="rounded-[var(--radius-card)] border"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
          >
            <EmptyState
              title="No audit entries match"
              description="Nothing in the trail matches these filters. Clear them to see the most recent entries."
            />
          </div>
        ) : (
          <Panel title="Entries" description={`${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}, newest first.`}>
            <div className="scroll-x">
              <table className="w-full min-w-[56rem] text-left text-sm">
                <thead>
                  <tr style={{ color: 'var(--text-muted)' }}>
                    <th scope="col" className="pb-2 text-xs font-medium">When</th>
                    <th scope="col" className="pb-2 text-xs font-medium">Actor</th>
                    <th scope="col" className="pb-2 text-xs font-medium">Action</th>
                    <th scope="col" className="pb-2 text-xs font-medium">Subject</th>
                    <th scope="col" className="pb-2 text-xs font-medium">Reason</th>
                    <th scope="col" className="pb-2 text-xs font-medium">Change</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((entry) => (
                    <tr key={entry.id} className="border-t align-top" style={{ borderColor: 'var(--border-subtle)' }}>
                      <td className="py-2 pr-4 whitespace-nowrap tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                        {dateTimeLabel(entry.createdAt)}
                      </td>
                      <td className="py-2 pr-4" style={{ color: 'var(--text-secondary)' }}>
                        {entry.actorId ? (
                          <Link href={`/admin/users/${entry.actorId}`} className="underline">
                            @{actorById.get(entry.actorId) ?? entry.actorId.slice(0, 8)}
                          </Link>
                        ) : (
                          'system'
                        )}
                        <span className="block text-xs" style={{ color: 'var(--text-muted)' }}>
                          {entry.actorRole?.toLowerCase() ?? 'no staff role'}
                        </span>
                      </td>
                      <th scope="row" className="py-2 pr-4 font-normal" style={{ color: 'var(--text-primary)' }}>
                        {entry.action}
                      </th>
                      <td className="py-2 pr-4" style={{ color: 'var(--text-secondary)' }}>
                        {entry.subjectType}
                        <span className="block font-mono text-xs" style={{ color: 'var(--text-muted)' }}>
                          {entry.subjectId ?? '—'}
                        </span>
                      </td>
                      <td className="py-2 pr-4" style={{ color: 'var(--text-secondary)' }}>{entry.reason ?? '—'}</td>
                      <td className="py-2">
                        {entry.before === null && entry.after === null ? (
                          <span style={{ color: 'var(--text-muted)' }}>—</span>
                        ) : (
                          <details>
                            <summary className="cursor-pointer text-xs" style={{ color: 'var(--accent)' }}>
                              Before / after
                            </summary>
                            <pre
                              className="mt-1 max-w-[28rem] overflow-x-auto rounded-[var(--radius-control)] border p-2 text-xs"
                              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                            >
{JSON.stringify({ before: entry.before, after: entry.after }, null, 2)}
                            </pre>
                          </details>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <PrivacyNote>
              Snapshots are redacted when they are written: tokens, hashes, emails and other sensitive fields are stored
              as a placeholder, not as their value. IP addresses are stored only as a keyed hash and are never displayed.
            </PrivacyNote>

            {entries.length === 100 ? (
              <div className="mt-4">
                <Link
                  href={`/admin/audit?${new URLSearchParams({
                    ...(action ? { action } : {}),
                    ...(subjectType ? { subjectType } : {}),
                    ...(subjectId ? { subjectId } : {}),
                    ...(actorId ? { actorId } : {}),
                    cursor: entries[entries.length - 1]?.id ?? '',
                  }).toString()}`}
                  className="inline-flex h-9 items-center rounded-[var(--radius-control)] border px-3 text-sm"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                >
                  Older entries
                </Link>
              </div>
            ) : null}
          </Panel>
        )}
      </div>
    </Shell>
  )
}
