import Link from 'next/link'
import type { Metadata } from 'next'
import { db } from '@/lib/db'
import { Badge, Stat, Unavailable } from '@/components/ui'
import { StatusBadge, humaniseStatus } from '@/components/dashboard/status-badge'
import { AUTOMATIC_BADGE_KINDS, BADGE_CRITERIA } from '@/lib/badges'
import { AdminSelect, ReasonField, SubmitButton } from '@/components/admin/controls'
import {
  AccessNotice,
  ActionNotice,
  DefinitionRow,
  PageHeader,
  Panel,
  PrivacyNote,
  SectionNav,
  Shell,
  first,
} from '@/components/dashboard/shell'
import { listActions } from '@/server/services/moderation-service'
import { listAuditTrail } from '@/server/services/audit-service'
import { adminNav, staffGate } from '../../guard'
import { grantBadgeAction, revokeBadgeAction, takeModerationAction } from '../../actions'
import { labelForKey } from '@/components/auth/enrolment-questions'
import { GEMA_STATUS_META, formatIpi } from '@/lib/gema'
import { musicRoleLabel } from '@/lib/music-roles'

export const metadata: Metadata = {
  title: 'Account inspection',
  description: 'Public profile, verification state and moderation history for one account.',
}

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const USER_ACTIONS = [
  { value: 'WARNING_ISSUED', label: 'Issue a warning' },
  { value: 'NOTE_ADDED', label: 'Add a note' },
]

/**
 * The three account-state changes, each on its own form.
 *
 * They were previously entries in a dropdown next to warnings and notes, which
 * put "add an internal note" one keystroke away from "end every session this
 * person has". Separate forms with their own consequence text make the
 * destructive ones deliberate, and each still goes through the same moderation
 * service, so the state change, the moderation record and the audit entry are
 * written in one transaction.
 */
const ACCOUNT_STATE_ACTIONS = [
  {
    action: 'ACCOUNT_SUSPENDED',
    label: 'Suspend account',
    consequence:
      'Sets the account to suspended and revokes every live session, so the person is signed out everywhere immediately. Their public content stays up unless it is removed separately.',
    tone: 'danger' as const,
  },
  {
    action: 'ACCOUNT_RESTRICTED',
    label: 'Restrict account',
    consequence:
      'Sets the account to restricted. Sessions are left alone — this is the lighter measure, for when someone should keep access but not keep going.',
    tone: 'quiet' as const,
  },
  {
    action: 'ACCOUNT_RESTORED',
    label: 'Restore account',
    consequence:
      'Returns the account to active and clears the status reason. It does not sign anyone back in; they simply can sign in again.',
    tone: 'quiet' as const,
  },
]

/** What a staff reviewer can actually have checked before granting VERIFIED. */
const VERIFICATION_METHODS = [
  { value: 'Government-issued identity document checked', label: 'Government-issued ID checked' },
  { value: 'Business registration checked', label: 'Business registration checked' },
  { value: 'Rights-holder documentation checked', label: 'Rights-holder documentation checked' },
  { value: 'Live call with document check', label: 'Live call with document check' },
]

const STAFF_GRANTABLE_BADGES = Object.values(BADGE_CRITERIA).filter(
  (criterion) => criterion.grant === 'STAFF_ONLY',
)

function dateTimeLabel(value: Date | null): string {
  return value
    ? value.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '—'
}

function count(value: number): string {
  return value.toLocaleString('en-GB')
}

export default async function AdminUserPage({ params, searchParams }: PageProps) {
  const gate = await staffGate('Account inspection')
  if (!gate.ok) return gate.refusal

  const { id } = await params
  const search = await searchParams

  const user = await db.user.findUnique({
    where: { id },
    select: {
      id: true,
      handle: true,
      handleDisplay: true,
      displayName: true,
      role: true,
      staffRole: true,
      status: true,
      statusReason: true,
      emailVerifiedAt: true,
      suspendedAt: true,
      lastLoginAt: true,
      lastSeenAt: true,
      createdAt: true,
      deletedAt: true,
      followerCount: true,
      followingCount: true,
      trackCount: true,
      badges: { select: { kind: true, grantedAt: true, expiresAt: true }, orderBy: { grantedAt: 'desc' } },
      profile: {
        select: {
          tagline: true,
          city: true,
          country: true,
          providerType: true,
          availability: true,
          profileViewCount: true,
          genres: true,
          skills: true,
          bio: true,
          instruments: true,
          languages: true,
          timezone: true,
          availabilityNote: true,
          responseTimeHours: true,
          musicRoles: true,
          gemaStatus: true,
          gemaIpiNumber: true,
        },
      },
      // The enrolment answers. Collected at signup and, until now, visible
      // nowhere — which made asking for them pointless.
      enrolmentAnswers: {
        select: { key: true, value: true },
        orderBy: { key: 'asc' },
      },
    },
  })

  if (!user) {
    return (
      <Shell>
        <PageHeader title="Account inspection" />
        <SectionNav items={adminNav()} current="overview" />
        <AccessNotice
          title="No such account"
          description="There is no user with that id. It may have been hard-deleted, or the link may be wrong."
          primaryHref="/admin"
          primaryLabel="Back to search"
        />
      </Shell>
    )
  }

  const [reportsAgainst, moderationHistory, audit, orderCount, salesCount] = await Promise.all([
    db.moderationReport.groupBy({
      by: ['status'],
      where: { subject: 'USER', subjectId: user.id },
      _count: { _all: true },
    }),
    listActions(gate.user, 'USER', user.id),
    listAuditTrail(gate.user, { subjectId: user.id, limit: 25 }),
    db.order.count({ where: { buyerId: user.id } }),
    db.orderItem.count({ where: { sellerId: user.id } }),
  ])

  const actorIds = [...new Set(moderationHistory.map((action) => action.actorId))]
  const actors = await db.user.findMany({
    where: { id: { in: actorIds } },
    select: { id: true, handleDisplay: true },
  })
  const actorById = new Map(actors.map((actor) => [actor.id, actor.handleDisplay]))

  return (
    <Shell wide>
      <PageHeader
        title={user.displayName}
        description={`@${user.handleDisplay} · account inspection`}
        actions={
          <>
            <StatusBadge status={user.status} size="md" />
            <Link href={`/u/${user.handle}`} className="text-sm underline" style={{ color: 'var(--accent)' }}>
              Public profile
            </Link>
          </>
        }
      />
      <SectionNav items={adminNav()} current="overview" />
      <ActionNotice notice={first(search.notice)} />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Tracks" value={count(user.trackCount)} />
        <Stat label="Followers" value={count(user.followerCount)} />
        <Stat label="Orders placed" value={count(orderCount)} />
        <Stat label="Line items sold" value={count(salesCount)} />
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <Panel title="Account" description="Fields that decide what this account may do.">
          <dl>
            <DefinitionRow label="Handle">@{user.handleDisplay}</DefinitionRow>
            <DefinitionRow label="Role">{user.role.toLowerCase()}</DefinitionRow>
            <DefinitionRow label="Staff role">{user.staffRole ? user.staffRole.toLowerCase() : 'none'}</DefinitionRow>
            <DefinitionRow label="Status"><StatusBadge status={user.status} /></DefinitionRow>
            <DefinitionRow label="Status reason">{user.statusReason ?? '—'}</DefinitionRow>
            <DefinitionRow label="Email verified">
              {user.emailVerifiedAt ? dateTimeLabel(user.emailVerifiedAt) : 'Not verified'}
            </DefinitionRow>
            <DefinitionRow label="Suspended">{dateTimeLabel(user.suspendedAt)}</DefinitionRow>
            <DefinitionRow label="Joined">{dateTimeLabel(user.createdAt)}</DefinitionRow>
            <DefinitionRow label="Last login">{dateTimeLabel(user.lastLoginAt)}</DefinitionRow>
            <DefinitionRow label="Last seen">{dateTimeLabel(user.lastSeenAt)}</DefinitionRow>
            <DefinitionRow label="Deleted">{dateTimeLabel(user.deletedAt)}</DefinitionRow>
          </dl>
          <PrivacyNote>
            Email addresses, password state, sessions, message bodies and private project files are deliberately not
            loaded here. Inspection is limited to what is needed to decide on an account.
          </PrivacyNote>
        </Panel>

        <div className="grid gap-4">
          <Panel
            title="Verification and badges"
            description="What this account currently holds, and what each badge actually asserts."
          >
            {user.badges.length === 0 ? (
              <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
                This account holds no badges.
              </p>
            ) : (
              <ul className="grid gap-3">
                {user.badges.map((badge) => {
                  const criterion = BADGE_CRITERIA[badge.kind]
                  return (
                    <li
                      key={badge.kind}
                      className="border-t pt-3 first:border-t-0 first:pt-0"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge label={criterion.label} tone="secondary" />
                        <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                          {criterion.grant === 'STAFF_ONLY' ? 'staff-granted' : 'automatic'} ·
                          granted {badge.grantedAt.toLocaleDateString('en-GB')}
                          {badge.expiresAt
                            ? ` · expires ${badge.expiresAt.toLocaleDateString('en-GB')}`
                            : ''}
                        </span>
                      </div>
                      <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
                        {criterion.criterion}
                      </p>
                      <form action={revokeBadgeAction} className="mt-2 grid gap-2">
                        <input type="hidden" name="userId" value={user.id} />
                        <input type="hidden" name="kind" value={badge.kind} />
                        <ReasonField
                          id={`revoke-reason-${badge.kind}`}
                          rows={2}
                          label={`Reason for revoking ${criterion.label} (required)`}
                          hint={
                            criterion.grant === 'STAFF_ONLY'
                              ? 'Stored on the audit trail with your name.'
                              : 'Stored on the audit trail. This badge is derived from account state, so it will return at the next sync if the account still qualifies.'
                          }
                        />
                        <div>
                          <SubmitButton tone="danger">Revoke {criterion.label}</SubmitButton>
                        </div>
                      </form>
                    </li>
                  )
                })}
              </ul>
            )}

            <div className="mt-4 border-t pt-4" style={{ borderColor: 'var(--border-subtle)' }}>
              <h3 className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                Grant a badge
              </h3>
              <form action={grantBadgeAction} className="mt-2 grid gap-3">
                <input type="hidden" name="userId" value={user.id} />
                <AdminSelect
                  id="badge-kind"
                  name="kind"
                  label="Badge"
                  options={STAFF_GRANTABLE_BADGES.map((criterion) => ({
                    value: criterion.kind,
                    label: criterion.label,
                  }))}
                />
                <AdminSelect
                  id="badge-method"
                  name="method"
                  label="What you actually checked"
                  options={VERIFICATION_METHODS}
                  hint="Recorded as the badge’s evidence, alongside your handle and the timestamp."
                />
                <div className="grid gap-1">
                  <label htmlFor="badge-reference" className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    Internal reference (optional)
                  </label>
                  <input
                    id="badge-reference"
                    name="reference"
                    className="h-10 rounded-[var(--radius-control)] border px-3 text-sm"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      backgroundColor: 'var(--surface-base)',
                      color: 'var(--text-primary)',
                    }}
                    placeholder="Ticket or case id"
                  />
                </div>
                <ReasonField id="badge-reason" rows={2} label="Reason (required)" />
                <div>
                  <SubmitButton>Grant badge</SubmitButton>
                </div>
              </form>

              <div className="mt-4">
                <Unavailable
                  label="Granting an automatic badge by hand"
                  reason={`${AUTOMATIC_BADGE_KINDS.map((kind) => BADGE_CRITERIA[kind].label).join(', ')} are derived from account state and recomputed by the badge sync. Granting one here would assert something RORO has not checked, and the next sync would undo it. Change the underlying facts instead.`}
                >
                  <SubmitButton tone="quiet">Grant automatic badge</SubmitButton>
                </Unavailable>
              </div>
            </div>

            <PrivacyNote>
              <strong>Verified is staff-granted only, and never derived from self-declared data.</strong>{' '}
              Nothing a user can supply about themselves — display name, links, a connected social
              account, a document they chose to upload — can grant it, because a badge derived from
              self-declaration would tell a buyer something the platform has not actually checked.
              The server enforces this: the grant path refuses any badge whose criterion is not
              staff-only, and it checks the compiled-in criteria rather than anything the form said.
              No identity document is stored or shown here; only which check was carried out, by
              whom, and when.
            </PrivacyNote>
          </Panel>

          <Panel title="Public profile" description="The same fields any visitor can already see.">
            {user.profile ? (
              <dl>
                <DefinitionRow label="Tagline">{user.profile.tagline ?? '—'}</DefinitionRow>
                <DefinitionRow label="Location">
                  {[user.profile.city, user.profile.country].filter(Boolean).join(', ') || '—'}
                </DefinitionRow>
                <DefinitionRow label="Provider type">{user.profile.providerType.toLowerCase()}</DefinitionRow>
                <DefinitionRow label="Availability">{humaniseStatus(user.profile.availability)}</DefinitionRow>
                <DefinitionRow label="Profile views">{count(user.profile.profileViewCount)}</DefinitionRow>
                          <DefinitionRow label="Genres">{user.profile.genres.join(', ') || '—'}</DefinitionRow>
                {/* Skills was already being fetched and never rendered. */}
                <DefinitionRow label="Skills">{user.profile.skills.join(', ') || '—'}</DefinitionRow>
                <DefinitionRow label="Instruments">
                  {user.profile.instruments.join(', ') || '—'}
                </DefinitionRow>
                <DefinitionRow label="Languages">
                  {user.profile.languages.join(', ') || '—'}
                </DefinitionRow>
                <DefinitionRow label="Timezone">{user.profile.timezone ?? '—'}</DefinitionRow>
                <DefinitionRow label="Response time">
                  {user.profile.responseTimeHours ? `${user.profile.responseTimeHours} hours` : '—'}
                </DefinitionRow>
                <DefinitionRow label="Availability note">
                  {user.profile.availabilityNote ?? '—'}
                </DefinitionRow>
                <DefinitionRow label="Bio">{user.profile.bio ?? '—'}</DefinitionRow>
                <DefinitionRow label="Roles">
                  {user.profile.musicRoles.map(musicRoleLabel).join(', ') || '—'}
                </DefinitionRow>
                {/* Self-declared, and labelled as such: RORO cannot check
                    GEMA's register, and an unverified claim shown as a fact is
                    something a reviewer would act on. */}
                <DefinitionRow label="GEMA (self-declared)">
                  {GEMA_STATUS_META[user.profile.gemaStatus].label}
                  {user.profile.gemaIpiNumber ? ` · IPI ${formatIpi(user.profile.gemaIpiNumber)}` : ''}
                </DefinitionRow>
              </dl>
            ) : (
              <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
                This account has no profile row.
              </p>
            )}
          </Panel>

          <Panel
            title="Enrolment answers"
            description="What they told us when they joined. Their own words, unedited."
          >
            {user.enrolmentAnswers.length === 0 ? (
              <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
                This account signed up before the enrolment form existed, or skipped it.
              </p>
            ) : (
              <dl>
                {user.enrolmentAnswers.map((answer) => (
                  // Labelled from the shared question list rather than from a
                  // copy kept here, so a reworded question updates in both the
                  // form and this page at once.
                  <DefinitionRow key={answer.key} label={labelForKey(answer.key)}>
                    {answer.value}
                  </DefinitionRow>
                ))}
              </dl>
            )}
          </Panel>

          <Panel title="Reports about this account" description="Counts by status. Report text lives in the queue.">
            {reportsAgainst.length === 0 ? (
              <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
                No report has ever named this account.
              </p>
            ) : (
              <ul className="flex flex-wrap gap-3">
                {reportsAgainst.map((row) => (
                  <li key={row.status} className="flex items-center gap-2 text-sm">
                    <StatusBadge status={row.status} />
                    <span className="tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                      {count(row._count._all)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>

      <div className="mt-4">
        <Panel
          title="Account state"
          description="Each change is its own form, with its own reason, so none of them is a stray click in a dropdown."
        >
          <div className="grid gap-4 lg:grid-cols-3">
            {ACCOUNT_STATE_ACTIONS.map((item) => (
              <form
                key={item.action}
                action={takeModerationAction}
                className="grid content-start gap-2 rounded-[var(--radius-control)] border p-3"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <input type="hidden" name="subject" value="USER" />
                <input type="hidden" name="subjectId" value={user.id} />
                <input type="hidden" name="action" value={item.action} />
                <input type="hidden" name="returnTo" value={`/admin/users/${user.id}`} />
                <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {item.label}
                </h3>
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {item.consequence}
                </p>
                <ReasonField
                  id={`state-reason-${item.action}`}
                  rows={2}
                  label="Reason (required)"
                  hint="Written to the moderation record and the audit trail under your name."
                />
                <div>
                  <SubmitButton tone={item.tone}>{item.label}</SubmitButton>
                </div>
              </form>
            ))}
          </div>
          <PrivacyNote>
            The status change, the moderation record and the audit entry are written in one
            transaction by the moderation service — a suspension that is missing from the history,
            or a history entry for a suspension that did not happen, would both be worse than the
            action failing outright. The account&rsquo;s current status is read from the database on
            every render; nothing here trusts a status supplied by the page.
          </PrivacyNote>
        </Panel>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Panel
          title="Warnings and notes"
          description="Recorded against the account without changing what it can do. A reason is still mandatory."
        >
          <form action={takeModerationAction} className="grid gap-3">
            <input type="hidden" name="subject" value="USER" />
            <input type="hidden" name="subjectId" value={user.id} />
            <input type="hidden" name="returnTo" value={`/admin/users/${user.id}`} />

            <div className="grid gap-1">
              <label htmlFor="action" className="text-xs" style={{ color: 'var(--text-muted)' }}>
                Action
              </label>
              <select
                id="action"
                name="action"
                required
                className="h-10 rounded-[var(--radius-control)] border px-3 text-sm"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--surface-base)',
                  color: 'var(--text-primary)',
                }}
              >
                {USER_ACTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid gap-1">
              <label htmlFor="reason" className="text-xs" style={{ color: 'var(--text-muted)' }}>
                Reason (required)
              </label>
              <textarea
                id="reason"
                name="reason"
                required
                minLength={3}
                rows={3}
                className="rounded-[var(--radius-control)] border px-3 py-2 text-sm"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--surface-base)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>

            <button
              type="submit"
              className="inline-flex h-10 items-center justify-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
            >
              Record action
            </button>
          </form>
        </Panel>

        <Panel title="Moderation history" description="Actions taken on this account, newest first.">
          {moderationHistory.length === 0 ? (
            <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
              No moderation action has ever been taken on this account.
            </p>
          ) : (
            <ul className="grid gap-3">
              {moderationHistory.map((action) => (
                <li key={action.id} className="border-t pt-3 first:border-t-0 first:pt-0" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                      {humaniseStatus(action.action)}
                    </span>
                    <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      @{actorById.get(action.actorId) ?? 'unknown'} · {dateTimeLabel(action.createdAt)}
                    </span>
                  </div>
                  <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
                    {action.reason}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <div className="mt-4">
        <Panel
          title="Audit trail for this subject"
          description="Every recorded change whose subject id is this account."
          action={
            <Link href={`/admin/audit?subjectId=${user.id}`} className="text-sm underline" style={{ color: 'var(--accent)' }}>
              Open in the audit viewer
            </Link>
          }
        >
          {audit.length === 0 ? (
            <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
              Nothing has been recorded against this account.
            </p>
          ) : (
            <div className="scroll-x">
              <table className="w-full min-w-[40rem] text-left text-sm">
                <thead>
                  <tr style={{ color: 'var(--text-muted)' }}>
                    <th scope="col" className="pb-2 text-xs font-medium">When</th>
                    <th scope="col" className="pb-2 text-xs font-medium">Action</th>
                    <th scope="col" className="pb-2 text-xs font-medium">Actor role</th>
                    <th scope="col" className="pb-2 text-xs font-medium">Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {audit.map((entry) => (
                    <tr key={entry.id} className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                      <td className="py-2 pr-4 whitespace-nowrap tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                        {dateTimeLabel(entry.createdAt)}
                      </td>
                      <th scope="row" className="py-2 pr-4 font-normal" style={{ color: 'var(--text-primary)' }}>
                        {entry.action}
                      </th>
                      <td className="py-2 pr-4" style={{ color: 'var(--text-secondary)' }}>
                        {entry.actorRole?.toLowerCase() ?? 'system'}
                      </td>
                      <td className="py-2" style={{ color: 'var(--text-secondary)' }}>{entry.reason ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>
    </Shell>
  )
}
