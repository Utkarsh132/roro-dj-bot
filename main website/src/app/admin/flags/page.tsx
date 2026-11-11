import type { Metadata } from 'next'
import { db } from '@/lib/db'
import { Badge, Stat } from '@/components/ui'
import {
  ActionNotice,
  PageHeader,
  Panel,
  PrivacyNote,
  SectionNav,
  Shell,
  first,
} from '@/components/dashboard/shell'
import {
  DEFAULT_FEATURE_FLAGS,
  FEATURE_FLAG_KEYS,
  getFeatureFlagState,
} from '@/lib/feature-flags'
import { listAuditTrail } from '@/server/services/audit-service'
import { AdminNumber, CheckboxRow, ReasonField, SubmitButton } from '@/components/admin/controls'
import { Cell, NothingHere, Row, RowHeader, ScrollTable } from '@/components/admin/table'
import { adminNav, staffGate } from '../guard'
import { setFeatureFlagAction } from '../actions'

export const metadata: Metadata = {
  title: 'Feature flags',
  description: 'Every release flag, its rollout, and who last changed it.',
}

export const dynamic = 'force-dynamic'

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function count(value: number): string {
  return value.toLocaleString('en-GB')
}

function dateTimeLabel(value: Date | null): string {
  return value
    ? value.toLocaleString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : 'Never'
}

export default async function AdminFlagsPage({ searchParams }: PageProps) {
  // Flags are a release control for the whole platform, so this screen is
  // narrower than the rest of admin: ADMIN only, and the server action re-checks
  // the same role rather than trusting that this page rendered a form.
  const gate = await staffGate('Feature flags', 'ADMIN')
  if (!gate.ok) return gate.refusal

  const params = await searchParams

  const [rows, states, history] = await Promise.all([
    db.featureFlag.findMany({
      select: { key: true, description: true, isEnabled: true, rolloutPercent: true, updatedAt: true },
    }),
    Promise.all(FEATURE_FLAG_KEYS.map((key) => getFeatureFlagState(key))),
    listAuditTrail(gate.user, { action: 'feature_flag.updated', limit: 25 }),
  ])

  const rowByKey = new Map(rows.map((row) => [row.key, row]))
  const stateByKey = new Map(states.map((state) => [state.key, state]))

  // The compiled-in list is the source of truth for which flags exist: a flag
  // with no row has never been reviewed and is off, and a row for a key the code
  // no longer knows about should be visible rather than silently dropped.
  const known = FEATURE_FLAG_KEYS.map((key) => {
    const row = rowByKey.get(key)
    const definition = DEFAULT_FEATURE_FLAGS.find((flag) => flag.key === key)
    const state = stateByKey.get(key)
    return {
      key,
      description: row?.description ?? definition?.description ?? 'No description recorded.',
      isEnabled: row?.isEnabled ?? false,
      rolloutPercent: row?.rolloutPercent ?? 0,
      updatedAt: row?.updatedAt ?? null,
      hasRow: row !== undefined,
      isForced: state?.isForced ?? false,
      effectivelyEnabled: state?.isEnabled ?? false,
    }
  })

  const orphans = rows.filter((row) => !(FEATURE_FLAG_KEYS as readonly string[]).includes(row.key))

  const liveCount = known.filter((flag) => flag.effectivelyEnabled).length
  const partialCount = known.filter(
    (flag) => flag.effectivelyEnabled && flag.rolloutPercent > 0 && flag.rolloutPercent < 100,
  ).length
  const forcedCount = known.filter((flag) => flag.isForced).length

  const auditActorIds = [...new Set(history.map((entry) => entry.actorId).filter((id): id is string => id !== null))]
  const actors = await db.user.findMany({
    where: { id: { in: auditActorIds } },
    select: { id: true, handleDisplay: true },
  })
  const actorById = new Map(actors.map((actor) => [actor.id, actor.handleDisplay]))

  return (
    <Shell wide>
      <PageHeader
        title="Feature flags"
        description={`Signed in as @${gate.user.handleDisplay}. Every change here takes effect within seconds for every request on this instance, and every change is written to the audit trail with your reason.`}
      />
      <SectionNav items={adminNav()} current="flags" />
      <ActionNotice notice={first(params.notice)} />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Flags defined" value={count(FEATURE_FLAG_KEYS.length)} hint="Known to this build" />
        <Stat label="On" value={count(liveCount)} hint="Enabled, including env-forced" />
        <Stat label="Partial rollout" value={count(partialCount)} hint="On, but below 100%" />
        <Stat label="Forced on by env" value={count(forcedCount)} hint="Overridden outside the database" />
      </div>

      <div className="mt-6 grid gap-4">
        {known.map((flag) => (
          <Panel
            key={flag.key}
            title={flag.key.toLowerCase().replace(/_/g, ' ')}
            description={flag.description}
            action={
              <span className="flex flex-wrap items-center gap-2">
                <Badge
                  label={flag.effectivelyEnabled ? 'On' : 'Off'}
                  tone={flag.effectivelyEnabled ? 'success' : 'neutral'}
                />
                <Badge label={`${flag.rolloutPercent}% rollout`} tone="secondary" />
                {flag.isForced ? <Badge label="Forced by env" tone="warning" /> : null}
              </span>
            }
          >
            <p className="mb-3 text-xs" style={{ color: 'var(--text-muted)' }}>
              {flag.hasRow
                ? `Last changed ${dateTimeLabel(flag.updatedAt)}.`
                : 'This flag has no database row yet, so it is off. Saving below creates the row.'}
              {flag.isForced
                ? ' The environment forces this flag on, so it is on at 100% regardless of what the row below says. Change the deployment configuration, not this form, to turn it off.'
                : ''}
            </p>

            <form action={setFeatureFlagAction} className="grid gap-3 sm:grid-cols-[auto_auto_1fr_auto] sm:items-end">
              <input type="hidden" name="key" value={flag.key} />
              <CheckboxRow
                id={`enabled-${flag.key}`}
                name="isEnabled"
                label="Enabled"
                defaultChecked={flag.isEnabled}
              />
              <AdminNumber
                id={`rollout-${flag.key}`}
                name="rolloutPercent"
                label="Rollout %"
                min={0}
                max={100}
                defaultValue={flag.rolloutPercent}
              />
              <ReasonField
                id={`reason-${flag.key}`}
                rows={2}
                placeholder="Why this is changing now."
                hint="Required. Stored on the audit trail with your name."
              />
              <div className="sm:pb-1">
                <SubmitButton>Save {flag.key.toLowerCase().replace(/_/g, ' ')}</SubmitButton>
              </div>
            </form>
          </Panel>
        ))}
      </div>

      {orphans.length > 0 ? (
        <div className="mt-4">
          <Panel
            title="Rows this build does not recognise"
            description="Flag rows whose key is not in the compiled-in list. They are inert — nothing reads them."
          >
            <ScrollTable
              caption="Unrecognised feature flag rows"
              minWidth="34rem"
              columns={['Key', 'Enabled', 'Rollout', 'Last changed']}
            >
              {orphans.map((row) => (
                <Row key={row.key}>
                  <RowHeader>{row.key}</RowHeader>
                  <Cell>{row.isEnabled ? 'yes' : 'no'}</Cell>
                  <Cell numeric>{row.rolloutPercent}%</Cell>
                  <Cell nowrap numeric>{dateTimeLabel(row.updatedAt)}</Cell>
                </Row>
              ))}
            </ScrollTable>
          </Panel>
        </div>
      ) : null}

      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <Panel title="How a partial rollout behaves" description="Worth knowing before you drag a percentage around.">
          <div className="grid gap-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
            <p>
              <strong style={{ color: 'var(--text-primary)' }}>Bucketing is deterministic per
              user.</strong>{' '}
              A user&rsquo;s bucket is a hash of their account id salted with the flag key, so the
              same account gets the same answer on every request, on every server, for as long as
              the percentage stays put. Nobody flickers between the old and the new experience
              mid-session, and support can reproduce what a specific user is seeing.
            </p>
            <p>
              Because the flag key salts the hash, an account that falls outside one rollout is not
              systematically outside every other one — being unlucky once does not mean never seeing
              anything new.
            </p>
            <p>
              Raising the percentage only ever adds accounts; nobody already inside is pushed out.
              Lowering it does remove accounts, which is the point of a kill switch, but it means a
              rollout is not perfectly reversible from a user&rsquo;s point of view — they will have
              seen the feature.
            </p>
            <p>
              A signed-out visitor has no stable identity to bucket, so they only ever see a flag
              that is on at 100%. A flag with no row at all is off: a feature nobody has reviewed
              should not ship because a row was missing.
            </p>
          </div>
        </Panel>

        <Panel title="Recent flag changes" description="Read from the audit trail, newest first.">
          {history.length === 0 ? (
            <NothingHere>No flag change has been recorded yet.</NothingHere>
          ) : (
            <ScrollTable
              caption="Recent feature flag changes"
              minWidth="38rem"
              columns={['When', 'Flag', 'By', 'Reason']}
            >
              {history.map((entry) => (
                <Row key={entry.id}>
                  <Cell nowrap numeric>{dateTimeLabel(entry.createdAt)}</Cell>
                  <RowHeader>{entry.subjectId ?? '—'}</RowHeader>
                  <Cell>
                    {entry.actorId ? `@${actorById.get(entry.actorId) ?? 'unknown'}` : 'system'}
                  </Cell>
                  <Cell>{entry.reason ?? '—'}</Cell>
                </Row>
              ))}
            </ScrollTable>
          )}
          <PrivacyNote>
            Flags are platform configuration, not user data. Nothing on this page reads a user
            record; the change log shows the staff account that acted, the flag, and the reason
            given — never who was inside a rollout.
          </PrivacyNote>
        </Panel>
      </div>
    </Shell>
  )
}
