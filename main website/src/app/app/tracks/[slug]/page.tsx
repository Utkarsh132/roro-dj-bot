import Link from 'next/link'
import { notFound } from 'next/navigation'
import type { Metadata } from 'next'
import { canSell, getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { formatMoney, isCurrency } from '@/lib/money'
import { getTrackForViewer, publishBlockers } from '@/server/services/track-service'
import { Badge, type BadgeTone } from '@/components/ui'
import { AccessNotice, DefinitionRow, PageHeader, Panel, Shell } from '@/components/dashboard/shell'
import { PublishControls } from './publish-controls'

export const metadata: Metadata = {
  title: 'Track',
  description: 'Prepare a track for publication.',
}

// Reading the session already makes this route dynamic, so it is not forced.

const TONES: Record<string, BadgeTone> = {
  DRAFT: 'neutral',
  PROCESSING: 'warning',
  PUBLISHED: 'success',
  UNLISTED: 'accent',
  ARCHIVED: 'neutral',
  TAKEN_DOWN: 'danger',
}

/** Blank and zero are two different promises, so they read differently here. */
function limitLabel(value: number | null): string {
  if (value === null) return 'Unlimited'
  if (value === 0) return 'Not permitted'
  return value.toLocaleString('en-GB')
}

interface PageProps {
  params: Promise<{ slug: string }>
}

export default async function TrackDetailPage({ params }: PageProps) {
  const { slug } = await params
  const actor = await getCurrentUser()

  if (!actor || !canSell(actor)) {
    return (
      <Shell>
        <PageHeader title="Track" />
        <AccessNotice
          title={actor ? 'This is a producer feature' : 'Sign in to continue'}
          description={
            actor
              ? 'Preparing a track for sale needs a producer account.'
              : 'This page shows an unpublished track, so it is only ever rendered for its owner.'
          }
          primaryHref={actor ? '/app/settings' : `/signin?next=/app/tracks/${slug}`}
          primaryLabel={actor ? 'Open account settings' : 'Sign in'}
          secondaryHref="/beats"
          secondaryLabel="Browse beats"
        />
      </Shell>
    )
  }

  // A draft belonging to someone else is not found rather than forbidden — the
  // service resolves it as a predicate, and the page keeps that answer.
  const track = await getTrackForViewer(actor, { slug }).catch(() => null)
  if (!track || !track.viewerIsOwner) notFound()

  const previewAsset = track.previewAssetId
    ? await db.asset.findUnique({
        where: { id: track.previewAssetId },
        select: { status: true },
      })
    : null

  // The same function the write path calls, so a disabled button and a rejected
  // publish can never disagree about the reason.
  const blockers = publishBlockers({
    status: track.status,
    previewAsset,
    activeLicenceOptionCount: track.licenceOptions.length,
    exclusiveSoldAt: track.exclusiveSoldAt,
  })

  // A track has no currency of its own; the tiers carry it, and the service
  // already refuses a set that mixes two.
  const tierCurrency = track.licenceOptions[0]?.currency
  const currency = tierCurrency && isCurrency(tierCurrency) ? tierCurrency : 'EUR'

  return (
    <Shell>
      <PageHeader
        title={track.title}
        description="Everything that must be true before this is on sale, and what it will say when it is."
        actions={
          <Badge tone={TONES[track.status] ?? 'neutral'} label={track.status.replace('_', ' ').toLowerCase()} />
        }
      />

      <div className="flex flex-col gap-6">
        <Panel
          title="Before it can be published"
          description="Checked by the service that performs the transition, not by this page."
        >
          {blockers.length === 0 ? (
            <p className="text-sm" style={{ color: 'var(--color-success-600)' }}>
              Everything this track needs is in place.
            </p>
          ) : (
            <ul className="mb-4 flex flex-col gap-2">
              {blockers.map((blocker) => (
                <li key={blocker.code} className="text-sm" style={{ color: 'var(--color-danger-500)' }}>
                  {blocker.message}
                </li>
              ))}
            </ul>
          )}

          <div className="mt-4">
            <PublishControls
              slug={track.slug}
              trackId={track.id}
              masterAssetId={track.masterAssetId}
              canPublish={blockers.length === 0 && track.status !== 'PUBLISHED'}
              needsPreview={blockers.some((blocker) => blocker.code === 'NO_PREVIEW')}
            />
          </div>
        </Panel>

        <Panel title="Details">
          <dl className="flex flex-col">
            <DefinitionRow label="Link">/beats/{track.slug}</DefinitionRow>
            <DefinitionRow label="BPM">{track.bpm ?? '—'}</DefinitionRow>
            <DefinitionRow label="Key">{track.musicalKey ?? '—'}</DefinitionRow>
            <DefinitionRow label="Genre">
              {[track.genre, track.subgenre].filter(Boolean).join(' · ') || '—'}
            </DefinitionRow>
            <DefinitionRow label="Mood">{track.mood ?? '—'}</DefinitionRow>
            <DefinitionRow label="Tags">{track.tags.join(', ') || '—'}</DefinitionRow>
            <DefinitionRow label="Instruments">{track.instruments.join(', ') || '—'}</DefinitionRow>
            <DefinitionRow label="Vocals">{track.isInstrumental ? 'Instrumental' : 'Has vocals'}</DefinitionRow>
            <DefinitionRow label="Explicit">{track.isExplicit ? 'Yes' : 'No'}</DefinitionRow>
            <DefinitionRow label="Your sample declaration">
              {track.sampleDeclaration.replace(/_/g, ' ').toLowerCase()}
              {track.sampleNotes ? ` — ${track.sampleNotes}` : ''}
            </DefinitionRow>
          </dl>
          <p className="mt-4 text-xs" style={{ color: 'var(--text-muted)' }}>
            The sample declaration is your statement, shown to buyers as your statement. RORO has not
            analysed the audio and is not confirming it.
          </p>
        </Panel>

        <Panel
          title="Licence tiers"
          description="What a buyer is offered. Blank limits read as unlimited; a zero reads as not permitted."
        >
          {track.licenceOptions.length === 0 ? (
            <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
              No active tiers. A track with nothing to buy cannot be published.
            </p>
          ) : (
            <ul className="flex flex-col gap-3">
              {track.licenceOptions.map((option) => (
                <li
                  key={option.id}
                  className="rounded-[var(--radius-control)] border p-3"
                  style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-base)' }}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {option.name}
                      {option.isExclusive ? ' — exclusive' : ''}
                    </span>
                    <span className="text-sm tabular-nums" style={{ color: 'var(--text-primary)' }}>
                      {formatMoney(option.priceMinor, currency)}
                    </span>
                  </div>
                  <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
                    Distribution {limitLabel(option.distributionLimit)} · Streams{' '}
                    {limitLabel(option.streamLimit)} · Videos {limitLabel(option.videoLimit)} · Radio{' '}
                    {limitLabel(option.radioStationLimit)}
                  </p>
                  <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
                    {option.fileFormats.join(', ')}
                    {option.includesStems ? ' · stems included' : ''}
                    {option.termMonths === null ? ' · perpetual' : ` · ${option.termMonths} months`}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Link href="/app/tracks" className="text-sm underline" style={{ color: 'var(--accent)' }}>
          Back to your tracks
        </Link>
      </div>
    </Shell>
  )
}
