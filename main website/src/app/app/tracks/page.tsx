import Link from 'next/link'
import type { Metadata } from 'next'
import type { TrackStatus } from '@/generated/prisma'
import { canSell, getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { formatMoneyCompact, isCurrency } from '@/lib/money'
import { listTracks } from '@/server/services/track-service'
import { Badge, EmptyState, type BadgeTone } from '@/components/ui'
import { AccessNotice, Chip, PageHeader, Panel, Shell, first, hrefWith } from '@/components/dashboard/shell'

export const metadata: Metadata = {
  title: 'Your tracks',
  description: 'The tracks you have uploaded, their status and their licence tiers.',
}

export const dynamic = 'force-dynamic'

/**
 * The producer's own catalogue.
 *
 * `listTracks` returns unpublished rows only when the caller asks for their own
 * `producerId`, so the drafts on this page are visible because the session owns
 * them — not because the page decided to show them.
 */

const PAGE_SIZE = 30

/** Statuses a producer can filter on. `TAKEN_DOWN` is moderation's, not theirs. */
const FILTERS: readonly TrackStatus[] = ['DRAFT', 'PROCESSING', 'PUBLISHED', 'UNLISTED', 'ARCHIVED']

const TONES: Record<string, BadgeTone> = {
  DRAFT: 'neutral',
  PROCESSING: 'warning',
  PUBLISHED: 'success',
  UNLISTED: 'accent',
  ARCHIVED: 'neutral',
  TAKEN_DOWN: 'danger',
}

/** What each status means for the producer, in one line. */
const STATUS_MEANING: Record<string, string> = {
  DRAFT: 'Only you can see it. Publish when the audio and tiers are ready.',
  PROCESSING: 'The preview is still being generated.',
  PUBLISHED: 'Listed in the marketplace and buyable.',
  UNLISTED: 'Reachable by link, not in the catalogue.',
  ARCHIVED: 'Withdrawn. Issued licences are unaffected.',
  TAKEN_DOWN: 'Removed by moderation.',
}

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function count(value: number): string {
  return value.toLocaleString('en-GB')
}

export default async function ProducerTracksPage({ searchParams }: PageProps) {
  const params = await searchParams
  const actor = await getCurrentUser()

  if (!actor) {
    return (
      <Shell>
        <PageHeader title="Your tracks" />
        <AccessNotice
          title="Sign in to see your catalogue"
          description="This page lists the tracks on your own producer account, including drafts, so it is only shown to a signed-in owner."
          primaryHref="/signin?next=/app/tracks"
          primaryLabel="Sign in"
          secondaryHref="/beats"
          secondaryLabel="Browse beats instead"
        />
      </Shell>
    )
  }

  if (!canSell(actor)) {
    return (
      <Shell>
        <PageHeader title="Your tracks" />
        <AccessNotice
          title="This is a producer feature"
          description="Uploading and selling tracks needs a producer account. Your account can buy and download licences, but it cannot hold a catalogue yet. Switching is done in your account settings and does not affect anything you have already bought."
          primaryHref="/app/settings"
          primaryLabel="Open account settings"
          secondaryHref="/beats"
          secondaryLabel="Browse beats"
        />
      </Shell>
    )
  }

  const statusParam = first(params.status)
  const status = FILTERS.includes(statusParam as TrackStatus) ? (statusParam as TrackStatus) : undefined
  const page = Math.max(1, Number.parseInt(first(params.page) ?? '1', 10) || 1)

  const result = await listTracks(actor, {
    producerId: actor.id,
    ...(status ? { statuses: [status] } : {}),
    sort: 'newest',
    limit: PAGE_SIZE,
    offset: (page - 1) * PAGE_SIZE,
  })

  // Licence tiers are not part of the track summary, so the count for the whole
  // page is fetched in one grouped query rather than one query per row.
  const tierCounts = await db.trackLicenceOption.groupBy({
    by: ['trackId'],
    where: { trackId: { in: result.items.map((track) => track.id) }, isActive: true },
    _count: { _all: true },
  })
  const tiersByTrack = new Map(tierCounts.map((row) => [row.trackId, row._count._all]))

  const href = (overrides: Record<string, string | undefined>) =>
    hrefWith('/app/tracks', { status, page: page > 1 ? String(page) : undefined }, overrides)

  return (
    <Shell>
      <PageHeader
        title="Your tracks"
        description="Everything you have uploaded, whether or not it is on sale. Drafts and unlisted tracks appear here and nowhere public."
        actions={
          <Link
            href="/app/tracks/new"
            className="inline-flex h-10 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
          >
            Upload a track
          </Link>
        }
      />

      <div className="scroll-x mb-6 flex gap-2 pb-1">
        <Chip href={href({ status: undefined, page: undefined })} active={!status}>
          All
        </Chip>
        {FILTERS.map((value) => (
          <Chip key={value} href={href({ status: value, page: undefined })} active={status === value}>
            {value.charAt(0) + value.slice(1).toLowerCase()}
          </Chip>
        ))}
      </div>

      <Panel
        title={status ? `${status.charAt(0)}${status.slice(1).toLowerCase()} tracks` : 'All tracks'}
        description="Plays and saves are lifetime totals. Tier count is the number of licence options currently on sale."
      >
        {result.items.length === 0 ? (
          <EmptyState
            title={status ? 'Nothing with that status' : 'No tracks yet'}
            description={
              status
                ? 'Clear the filter to see the rest of your catalogue.'
                : 'Upload your first track: an audio file, a few details, and at least one licence tier before it can be published.'
            }
            action={
              <Link
                href={status ? '/app/tracks' : '/app/tracks/new'}
                className="inline-flex h-10 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
              >
                {status ? 'Show all tracks' : 'Upload a track'}
              </Link>
            }
          />
        ) : (
          <ul className="flex flex-col gap-2">
            {result.items.map((track) => {
              const tiers = tiersByTrack.get(track.id) ?? 0
              const currency = track.currency && isCurrency(track.currency) ? track.currency : 'EUR'
              return (
                <li
                  key={track.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border p-3"
                  style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-base)' }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {track.title}
                      </span>
                      <Badge
                        tone={TONES[track.status] ?? 'neutral'}
                        size="sm"
                        label={track.status.replace('_', ' ').toLowerCase()}
                      />
                    </div>
                    <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
                      {STATUS_MEANING[track.status] ?? ''}
                    </p>
                    <p className="mt-1 text-xs tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                      {count(track.playCount)} plays · {count(track.saveCount)} saves ·{' '}
                      {tiers === 0 ? 'no licence tiers' : `${count(tiers)} licence ${tiers === 1 ? 'tier' : 'tiers'}`}
                      {track.fromPriceMinor != null && tiers > 0
                        ? ` · from ${formatMoneyCompact(track.fromPriceMinor, currency)}`
                        : ''}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-3">
                    {track.status === 'PUBLISHED' ? (
                      <Link
                        href={`/beats/${track.slug}`}
                        className="text-sm underline"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        View
                      </Link>
                    ) : null}
                    <Link
                      href={`/app/tracks/${track.slug}`}
                      className="text-sm font-medium underline"
                      style={{ color: 'var(--accent)' }}
                    >
                      {track.status === 'DRAFT' || track.status === 'UNLISTED' ? 'Edit or publish' : 'Edit'}
                    </Link>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </Panel>

      {(page > 1 || result.hasMore) && (
        <nav className="mt-6 flex items-center justify-center gap-3" aria-label="Pagination">
          {page > 1 ? (
            <Link
              href={href({ page: String(page - 1) })}
              className="rounded-[var(--radius-control)] border px-4 py-2 text-sm"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            >
              Previous
            </Link>
          ) : null}
          <span className="text-sm tabular-nums" style={{ color: 'var(--text-muted)' }}>
            Page {page}
          </span>
          {result.hasMore ? (
            <Link
              href={href({ page: String(page + 1) })}
              className="rounded-[var(--radius-control)] border px-4 py-2 text-sm"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            >
              Next
            </Link>
          ) : null}
        </nav>
      )}
    </Shell>
  )
}
