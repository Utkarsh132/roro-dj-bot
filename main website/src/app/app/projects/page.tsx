import Link from 'next/link'
import type { Metadata } from 'next'
import { Briefcase, LogIn } from 'lucide-react'
import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { isCurrency } from '@/lib/money'
import { listProjects, type ProjectSide } from '@/server/services/project-service'
import { Badge, EmptyState, Price } from '@/components/ui'
import { PROJECT_STATUS_LABEL, PROJECT_STATUS_TONE } from '@/components/projects/project-status'

export const metadata: Metadata = {
  title: 'Projects',
  description: 'The work you have commissioned and the work you are delivering.',
}

export const dynamic = 'force-dynamic'

const SIDES: { value: ProjectSide; label: string; href: string }[] = [
  { value: 'ANY', label: 'All projects', href: '/app/projects' },
  { value: 'CLIENT', label: 'As client', href: '/app/projects?side=client' },
  { value: 'PROVIDER', label: 'As provider', href: '/app/projects?side=provider' },
]

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

export default async function ProjectsPage({ searchParams }: PageProps) {
  const params = await searchParams
  const actor = await getCurrentUser()

  if (!actor) {
    return (
      <main id="main" className="shell-mid py-8">
        <div
          className="rounded-[var(--radius-card)] border"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
        >
          <EmptyState
            icon={<LogIn aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />}
            title="Sign in to see your projects"
            description="Briefs, milestones, deliverables and the people working with you all live on your account."
            action={
              <Link
                href="/signin"
                className="inline-flex h-10 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
              >
                Sign in
              </Link>
            }
            secondaryAction={
              <Link href="/services" className="text-sm underline" style={{ color: 'var(--accent)' }}>
                Browse services instead
              </Link>
            }
          />
        </div>
      </main>
    )
  }

  const sideParam = first(params.side)?.toUpperCase()
  const side: ProjectSide =
    sideParam === 'CLIENT' ? 'CLIENT' : sideParam === 'PROVIDER' ? 'PROVIDER' : 'ANY'

  // The service decides which projects the actor may list — membership is in
  // the predicate, not in a filter here.
  const cursor = first(params.cursor)
  const page = await listProjects(actor, { side, limit: 30, ...(cursor ? { cursor } : {}) })
  const ids = page.items.map((project) => project.id)

  const [counterparties, milestoneCounts] = await Promise.all([
    db.user.findMany({
      where: {
        id: { in: [...new Set(page.items.flatMap((p) => [p.clientId, p.providerId]))] },
      },
      select: { id: true, handle: true, displayName: true },
    }),
    ids.length
      ? db.milestone.groupBy({
          by: ['projectId', 'status'],
          where: { projectId: { in: ids } },
          _count: { _all: true },
        })
      : [],
  ])

  const userById = new Map(counterparties.map((user) => [user.id, user]))
  const milestoneTotals = new Map<string, { total: number; released: number }>()
  for (const row of milestoneCounts) {
    const current = milestoneTotals.get(row.projectId) ?? { total: 0, released: 0 }
    current.total += row._count._all
    if (row.status === 'RELEASED' || row.status === 'APPROVED') current.released += row._count._all
    milestoneTotals.set(row.projectId, current)
  }

  return (
    <main id="main" className="shell-mid py-8">
      <header className="mb-5">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl" style={{ color: 'var(--text-primary)' }}>
          Projects
        </h1>
        <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
          Everything you are part of, whether you commissioned it or are delivering it.
        </p>
      </header>

      <div className="scroll-x mb-5 flex gap-2 pb-1">
        {SIDES.map((option) => (
          <Link
            key={option.value}
            href={option.href}
            aria-current={side === option.value ? 'page' : undefined}
            className="shrink-0 rounded-full border px-4 py-1.5 text-sm font-medium whitespace-nowrap"
            style={{
              borderColor: side === option.value ? 'var(--accent)' : 'var(--border-subtle)',
              backgroundColor: side === option.value ? 'var(--accent-soft)' : 'transparent',
              color: side === option.value ? 'var(--accent)' : 'var(--text-secondary)',
            }}
          >
            {option.label}
          </Link>
        ))}
      </div>

      {page.items.length === 0 ? (
        <div
          className="rounded-[var(--radius-card)] border"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
        >
          <EmptyState
            icon={<Briefcase aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />}
            title="No projects here yet"
            description="A project is created when a custom offer is accepted, or when a service order is placed."
            action={
              <Link
                href="/services"
                className="inline-flex h-10 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
              >
                Browse services
              </Link>
            }
          />
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {page.items.map((project) => {
            const isClient = project.clientId === actor.id
            const other = userById.get(isClient ? project.providerId : project.clientId)
            const totals = milestoneTotals.get(project.id)

            return (
              <li key={project.id}>
                <Link
                  href={`/app/projects/${project.id}`}
                  className="block rounded-[var(--radius-card)] border p-4 transition-colors"
                  style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {project.number}
                      </p>
                      <h2 className="mt-0.5 text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {project.title}
                      </h2>
                      <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
                        {isClient ? 'You commissioned' : 'You are delivering'} ·{' '}
                        {other ? `${other.displayName} (@${other.handle})` : 'Member'}
                      </p>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <Badge
                        label={PROJECT_STATUS_LABEL[project.status]}
                        tone={PROJECT_STATUS_TONE[project.status]}
                        size="sm"
                      />
                      <Price
                        amountMinor={project.budgetMinor}
                        currency={isCurrency(project.currency) ? project.currency : 'EUR'}
                        size="md"
                        compact
                      />
                    </div>
                  </div>

                  <p className="mt-3 line-clamp-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                    {project.brief}
                  </p>

                  <p className="mt-2 flex flex-wrap gap-x-3 text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    <span>{project.deliveryDays} day delivery</span>
                    <span>
                      Revisions {project.revisionsUsed}/{project.revisionsAllowed}
                    </span>
                    {totals ? (
                      <span>
                        {totals.released} of {totals.total} milestones approved or released
                      </span>
                    ) : null}
                    {project.dueAt ? <span>Due {project.dueAt.toLocaleDateString('en-GB')}</span> : null}
                  </p>
                </Link>
              </li>
            )
          })}
        </ul>
      )}

      {page.nextCursor ? (
        <nav className="mt-6 flex justify-center" aria-label="Pagination">
          <Link
            href={`/app/projects?${new URLSearchParams({
              ...(side === 'ANY' ? {} : { side: side.toLowerCase() }),
              cursor: page.nextCursor,
            }).toString()}`}
            className="rounded-[var(--radius-control)] border px-4 py-2 text-sm"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          >
            Older projects
          </Link>
        </nav>
      ) : null}
    </main>
  )
}
