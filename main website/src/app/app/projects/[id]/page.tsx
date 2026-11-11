import Link from 'next/link'
import { ArrowLeft, FileCheck2, LogIn, ShieldOff } from 'lucide-react'
import type { CollaboratorRole } from '@/generated/prisma'
import { getCurrentUser } from '@/lib/auth'
import { resolveAssetUrls } from '@/lib/asset-url'
import { db } from '@/lib/db'
import { isAppError } from '@/lib/errors'
import { isCurrency } from '@/lib/money'
import { getProject, type ProjectDetail } from '@/server/services/project-service'
import { listMilestones, type MilestoneWithDeliverables } from '@/server/services/milestone-service'
import { Avatar, Badge, EmptyState, Price } from '@/components/ui'
import {
  MILESTONE_STATUS_LABEL,
  MILESTONE_STATUS_TONE,
  PROJECT_STATUS_LABEL,
  PROJECT_STATUS_TONE,
} from '@/components/projects/project-status'

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ id: string }>
}

const ROLE_LABEL: Record<CollaboratorRole, string> = {
  ARTIST: 'Artist',
  PRODUCER: 'Producer',
  CO_PRODUCER: 'Co-producer',
  SONGWRITER: 'Songwriter',
  ENGINEER: 'Engineer',
  MIX_ENGINEER: 'Mix engineer',
  MASTERING_ENGINEER: 'Mastering engineer',
  VOCALIST: 'Vocalist',
  SESSION_MUSICIAN: 'Session musician',
  CONTRIBUTOR: 'Contributor',
  CLIENT: 'Client',
}

function date(value: Date | null): string {
  return value ? value.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'
}

/**
 * A project, for the people in it.
 *
 * `getProject` answers with 404 for a non-member rather than 403, because
 * confirming the project exists would tell a stranger that these two people are
 * working together. This page simply calls it and renders whatever it refuses
 * with — it never reads the row first and decides afterwards.
 */
export default async function ProjectPage({ params }: PageProps) {
  const { id } = await params
  const actor = await getCurrentUser()

  if (!actor) {
    return (
      <Shell>
        <div
          className="rounded-[var(--radius-card)] border"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
        >
          <EmptyState
            icon={<LogIn aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />}
            title="Sign in to open this project"
            description="Projects are visible only to their members."
            action={
              <Link
                href="/signin"
                className="inline-flex h-10 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
              >
                Sign in
              </Link>
            }
          />
        </div>
      </Shell>
    )
  }

  let project: ProjectDetail
  let milestones: MilestoneWithDeliverables[]
  try {
    project = await getProject(actor, id)
    milestones = await listMilestones(actor, id)
  } catch (error) {
    if (!isAppError(error)) throw error
    return (
      <Shell>
        <div
          className="rounded-[var(--radius-card)] border"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
        >
          <EmptyState
            icon={<ShieldOff aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />}
            title="This project is not available"
            description={`${error.message} Only the client, the provider and the collaborators added to a project can open it.`}
            action={
              <Link
                href="/app/projects"
                className="inline-flex h-10 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
              >
                Back to projects
              </Link>
            }
          />
        </div>
      </Shell>
    )
  }

  const currency = isCurrency(project.currency) ? project.currency : 'EUR'

  // Membership has already been proven above; these reads only add names, the
  // linked rights record and the service the project came from.
  const [principals, rights, service, profiles] = await Promise.all([
    db.user.findMany({
      where: { id: { in: [project.clientId, project.providerId] } },
      select: { id: true, handle: true, displayName: true },
    }),
    db.rightsRecord.findFirst({
      where: { projectId: project.id },
      select: { id: true, number: true, kind: true, generatedAt: true, contentHash: true, sequence: true },
    }),
    project.serviceId
      ? db.service.findUnique({
          where: { id: project.serviceId },
          select: { slug: true, title: true, provider: { select: { handle: true } } },
        })
      : null,
    db.profile.findMany({
      where: { userId: { in: project.members.map((member) => member.userId) } },
      select: { userId: true, avatarAssetId: true },
    }),
  ])

  const urls = await resolveAssetUrls(profiles.map((profile) => profile.avatarAssetId))
  const avatarByUser = new Map(
    profiles.map((profile) => [
      profile.userId,
      profile.avatarAssetId ? (urls.get(profile.avatarAssetId) ?? null) : null,
    ]),
  )

  const userById = new Map(principals.map((user) => [user.id, user]))
  const client = userById.get(project.clientId)
  const provider = userById.get(project.providerId)
  const deliverables = milestones.flatMap((milestone) =>
    milestone.deliverables.map((deliverable) => ({ deliverable, milestone })),
  )

  return (
    <Shell>
      <Link
        href="/app/projects"
        className="mb-4 inline-flex items-center gap-1.5 text-sm"
        style={{ color: 'var(--text-secondary)' }}
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        All projects
      </Link>

      <header
        className="rounded-[var(--radius-card)] border p-4 sm:p-5"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {project.number}
            </p>
            <h1 className="mt-1 text-xl font-semibold sm:text-2xl" style={{ color: 'var(--text-primary)' }}>
              {project.title}
            </h1>
            <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
              {client ? `${client.displayName} (@${client.handle})` : 'Client'} →{' '}
              {provider ? `${provider.displayName} (@${provider.handle})` : 'Provider'}
            </p>
          </div>
          <div className="flex flex-col items-end gap-1">
            <Badge
              label={PROJECT_STATUS_LABEL[project.status]}
              tone={PROJECT_STATUS_TONE[project.status]}
            />
            <Price amountMinor={project.budgetMinor} currency={currency} size="lg" compact tone="accent" />
            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Budget
            </span>
          </div>
        </div>

        <p
          className="mt-4 text-sm leading-relaxed break-words whitespace-pre-wrap"
          style={{ color: 'var(--text-secondary)' }}
        >
          {project.brief}
        </p>

        <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Fact label="Delivery" value={`${project.deliveryDays} days`} />
          <Fact label="Revisions" value={`${project.revisionsUsed} of ${project.revisionsAllowed} used`} />
          <Fact label="Due" value={date(project.dueAt)} />
          <Fact label="Started" value={date(project.startedAt)} />
        </dl>

        {project.genres.length > 0 ? (
          <ul className="mt-3 flex flex-wrap gap-1.5">
            {project.genres.map((genre) => (
              <li key={genre}>
                <Badge label={genre} tone="neutral" size="sm" />
              </li>
            ))}
          </ul>
        ) : null}

        <div className="mt-4 flex flex-wrap gap-2">
          {project.conversationId ? (
            <Link
              href={`/app/messages/${project.conversationId}`}
              className="inline-flex h-9 items-center rounded-[var(--radius-control)] border px-3 text-xs font-semibold"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
            >
              Open project thread
            </Link>
          ) : null}
          {service ? (
            <Link
              href={`/u/${service.provider.handle}`}
              className="inline-flex h-9 items-center rounded-[var(--radius-control)] border px-3 text-xs font-semibold"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
            >
              From service: {service.title}
            </Link>
          ) : null}
        </div>
      </header>

      <section className="mt-6">
        <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
          Milestones
        </h2>
        {milestones.length === 0 ? (
          <p className="mt-2 text-sm" style={{ color: 'var(--text-muted)' }}>
            This project has no milestones — it is paid as a single delivery.
          </p>
        ) : (
          <ol className="mt-3 flex flex-col gap-3">
            {milestones.map((milestone) => (
              <li
                key={milestone.id}
                className="rounded-[var(--radius-card)] border p-4"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {milestone.position + 1}. {milestone.title}
                    </p>
                    {milestone.description ? (
                      <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
                        {milestone.description}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <Badge
                      label={MILESTONE_STATUS_LABEL[milestone.status]}
                      tone={MILESTONE_STATUS_TONE[milestone.status]}
                      size="sm"
                    />
                    <Price
                      amountMinor={milestone.amountMinor}
                      currency={isCurrency(milestone.currency) ? milestone.currency : 'EUR'}
                      size="md"
                      compact
                    />
                  </div>
                </div>

                <p className="mt-2 flex flex-wrap gap-x-3 text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  <span>Due {date(milestone.dueAt)}</span>
                  <span>Funded {date(milestone.fundedAt)}</span>
                  <span>Submitted {date(milestone.submittedAt)}</span>
                  <span>Released {date(milestone.releasedAt)}</span>
                </p>

                {milestone.deliverables.length > 0 ? (
                  <ul className="mt-3 flex flex-col gap-2">
                    {milestone.deliverables.map((deliverable) => (
                      <li
                        key={deliverable.id}
                        className="rounded-[var(--radius-control)] px-3 py-2"
                        style={{ backgroundColor: 'var(--surface-inset)' }}
                      >
                        <p className="flex flex-wrap items-center gap-2 text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {deliverable.title}
                          <Badge label={`v${deliverable.version}`} tone="neutral" size="sm" decorative />
                          <Badge
                            label={deliverable.status.toLowerCase().replace('_', ' ')}
                            tone={
                              deliverable.status === 'ACCEPTED'
                                ? 'success'
                                : deliverable.status === 'REJECTED'
                                  ? 'danger'
                                  : 'warning'
                            }
                            size="sm"
                          />
                        </p>
                        {deliverable.notes ? (
                          <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
                            {deliverable.notes}
                          </p>
                        ) : null}
                        <p className="mt-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {deliverable.files.length} file{deliverable.files.length === 1 ? '' : 's'} · submitted{' '}
                          {date(deliverable.createdAt)}
                        </p>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="mt-6 grid gap-4 md:grid-cols-2">
        <div
          className="rounded-[var(--radius-card)] border p-4"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
        >
          <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            Members
          </h2>
          <ul className="mt-3 flex flex-col gap-3">
            {project.members.map((member) => (
              <li key={member.id} className="flex items-center gap-3">
                <Avatar
                  name={member.user.displayName}
                  src={avatarByUser.get(member.userId) ?? null}
                  size="sm"
                />
                <span className="min-w-0 flex-1">
                  <Link
                    href={`/u/${member.user.handle}`}
                    className="block truncate text-xs font-semibold"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {member.user.displayName}
                  </Link>
                  <span className="block truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    @{member.user.handle}
                    {member.canUpload ? ' · can upload' : ''}
                  </span>
                </span>
                <Badge label={ROLE_LABEL[member.role]} tone="secondary" size="sm" />
              </li>
            ))}
          </ul>
        </div>

        <div
          className="rounded-[var(--radius-card)] border p-4"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
        >
          <h2 className="flex items-center gap-1.5 text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            <FileCheck2 aria-hidden="true" className="size-4" />
            Rights record
          </h2>
          {rights ? (
            <dl className="mt-3 grid grid-cols-2 gap-3">
              <Fact label="Number" value={rights.number} />
              <Fact label="Kind" value={rights.kind.toLowerCase().replace('_', ' ')} />
              <Fact label="Generated" value={date(rights.generatedAt)} />
              <Fact label="Sequence" value={`#${rights.sequence}`} />
              <div className="col-span-2 min-w-0">
                <dt className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Content hash
                </dt>
                <dd className="mt-0.5 truncate font-mono text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                  {rights.contentHash}
                </dd>
              </div>
            </dl>
          ) : (
            <p className="mt-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
              No rights record has been generated for this project yet. One is written when the work
              completes, and it carries a hash of the terms agreed at that moment.
            </p>
          )}
        </div>
      </section>

      {deliverables.length === 0 ? null : (
        <p className="mt-4 text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {deliverables.length} deliverable{deliverables.length === 1 ? '' : 's'} across{' '}
          {milestones.length} milestone{milestones.length === 1 ? '' : 's'}.
        </p>
      )}
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main id="main" className="shell-mid py-8">
      {children}
    </main>
  )
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
        {label}
      </dt>
      <dd className="mt-0.5 truncate text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
        {value}
      </dd>
    </div>
  )
}
