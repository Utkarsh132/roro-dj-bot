import { readWaveformPeaks } from '@/lib/audio/waveform'
import Link from 'next/link'
import { getDictionary } from '@/lib/i18n/server'
import { notFound } from 'next/navigation'
import type { Metadata } from 'next'
import { getCurrentUser } from '@/lib/auth'
import { isAppError } from '@/lib/errors'
import { db } from '@/lib/db'
import { resolveAssetUrls } from '@/lib/asset-url'
import { formatCount, formatDuration } from '@/lib/cn'
import { getTrackForViewer, listTracks, type TrackSummary } from '@/server/services/track-service'
import { getPublicProfile } from '@/server/services/user-service'
import type { SampleDeclaration } from '@/generated/prisma'
import { Avatar, Badge } from '@/components/ui'
import { BeatGrid } from '@/components/beats/beat-grid'
import type { BeatCardTrack } from '@/components/beats/beat-card'
import { LicenceOptions, type LicenceOptionView } from '@/components/beats/licence-options'
import { TrackDetailPlayer } from '@/components/beats/track-detail-player'
import { cheapestLicenceOptionIds } from '../cheapest-licence'
import { LicenceExplainer } from '@/components/beats/licence-explainer'

interface PageProps {
  params: Promise<{ slug: string }>
}

/**
 * Sample status is a producer declaration, not a platform finding. The wording
 * says who is speaking, because a buyer reading "cleared" needs to know RORO
 * has not checked it.
 */
const SAMPLE_DECLARATION: Record<SampleDeclaration, { label: string; detail: string }> = {
  NO_SAMPLES: {
    label: 'Declared: no samples',
    detail: 'The producer states this beat contains no samples.',
  },
  ROYALTY_FREE_SAMPLES: {
    label: 'Declared: royalty-free samples',
    detail: 'The producer states any samples used are royalty-free.',
  },
  CLEARED_SAMPLES: {
    label: 'Declared: samples cleared',
    detail: 'The producer states the samples used have been cleared.',
  },
  UNCLEARED_SAMPLES: {
    label: 'Declared: uncleared samples',
    detail:
      'The producer states this beat contains samples that have not been cleared. Clearing them would be your responsibility.',
  },
  NOT_DECLARED: {
    label: 'Not declared',
    detail: 'The producer has not stated whether this beat contains samples.',
  },
}

async function loadTrack(slug: string) {
  const actor = await getCurrentUser()
  try {
    return { actor, track: await getTrackForViewer(actor, { slug }) }
  } catch (error) {
    if (isAppError(error) && error.code === 'NOT_FOUND') notFound()
    throw error
  }
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params
  const { track } = await loadTrack(slug)
  return {
    title: `${track.title} by ${track.producer.displayName}`,
    description: track.description ?? `License ${track.title} on RORO.`,
    // Self-referencing, overriding the root layout's inherited
    // `canonical: '/'`. Without it every one of these pages tells a crawler
    // it is a duplicate of the home page, while `app/sitemap.ts` submits it
    // as a URL worth indexing.
    alternates: { canonical: `/beats/${track.slug}` },
  }
}

/**
 * Turn catalogue summaries into playable cards.
 *
 * The preview asset and peaks are not part of the summary, so they are fetched
 * in one batch; a track with no playable preview is dropped rather than shown
 * with a play button that cannot work — same rule as the marketplace grid.
 */
async function toBeatCards(items: TrackSummary[]): Promise<BeatCardTrack[]> {
  if (items.length === 0) return []

  const extras = await db.track.findMany({
    where: { id: { in: items.map((t) => t.id) } },
    select: { id: true, previewAssetId: true, waveformPeaks: true },
  })
  const extraMap = new Map(extras.map((t) => [t.id, t]))

  const urls = await resolveAssetUrls([
    ...items.map((t) => t.artworkAssetId),
    ...extras.map((t) => t.previewAssetId),
  ])

  const cheapestOptions = await cheapestLicenceOptionIds(items.map((t) => t.id))

  return items.flatMap((track) => {
    const extra = extraMap.get(track.id)
    const previewUrl = extra?.previewAssetId ? urls.get(extra.previewAssetId) : undefined
    if (!previewUrl) return []

    return [
      {
        id: track.id,
        slug: track.slug,
        title: track.title,
        producerHandle: track.producer.handle,
        producerName: track.producer.displayName,
        artworkUrl: track.artworkAssetId ? (urls.get(track.artworkAssetId) ?? null) : null,
        previewUrl,
        durationSeconds: track.durationSeconds,
        waveformPeaks: Array.isArray(extra?.waveformPeaks) ? (extra.waveformPeaks as number[]) : null,
        fromPriceMinor: track.fromPriceMinor,
        currency: track.currency ?? 'EUR',
        bpm: track.bpm,
        musicalKey: track.musicalKey,
        genre: track.genre,
        mood: track.mood,
        playCount: track.playCount,
        saveCount: track.saveCount,
        cheapestOptionId: cheapestOptions.get(track.id) ?? null,
      },
    ]
  })
}

export default async function BeatDetailPage({ params }: PageProps) {
  const t = await getDictionary()
  const { slug } = await params
  const { actor, track } = await loadTrack(slug)

  // The detail page is a public product page: an unpublished track has no
  // public identity, so it is missing rather than shown in a partial state.
  if (track.status !== 'PUBLISHED') notFound()

  const [profile, similarPage, morePage] = await Promise.all([
    getPublicProfile(actor, track.producer.handle),
    // "Similar" is genre-scoped: the only similarity signal stored per track.
    track.genre
      ? listTracks(actor, { filters: { genres: [track.genre] }, sort: 'recommended', limit: 12 })
      : Promise.resolve({ items: [], hasMore: false }),
    listTracks(actor, { producerId: track.producerId, sort: 'newest', limit: 12 }),
  ])

  const [similar, more] = await Promise.all([
    toBeatCards(similarPage.items.filter((t) => t.id !== track.id).slice(0, 10)),
    toBeatCards(morePage.items.filter((t) => t.id !== track.id).slice(0, 10)),
  ])

  const urls = await resolveAssetUrls([
    track.artworkAssetId,
    track.previewAssetId,
    profile.profile?.avatarAssetId,
  ])
  const artworkUrl = track.artworkAssetId ? (urls.get(track.artworkAssetId) ?? null) : null
  const previewUrl = track.previewAssetId ? (urls.get(track.previewAssetId) ?? null) : null
  const avatarUrl = profile.profile?.avatarAssetId
    ? (urls.get(profile.profile.avatarAssetId) ?? null)
    : null

  const licenceOptions: LicenceOptionView[] = track.licenceOptions.map((option) => ({
    id: option.id,
    name: option.name,
    description: option.description,
    priceMinor: option.priceMinor,
    currency: option.currency,
    fileFormats: option.fileFormats,
    includesStems: option.includesStems,
    isExclusive: option.isExclusive,
    distributionLimit: option.distributionLimit,
    streamLimit: option.streamLimit,
    videoLimit: option.videoLimit,
    radioStationLimit: option.radioStationLimit,
    allowsCommercialUse: option.allowsCommercialUse,
    allowsMonetizedVideo: option.allowsMonetizedVideo,
    allowsLivePerformance: option.allowsLivePerformance,
    allowsMusicVideo: option.allowsMusicVideo,
    allowsRadio: option.allowsRadio,
    allowsContentId: option.allowsContentId,
    termMonths: option.termMonths,
    territory: option.territory,
    templateName: option.template?.name ?? null,
    templateSummary: option.template?.summary ?? null,
  }))

  const cheapest = licenceOptions.reduce<LicenceOptionView | null>(
    (best, option) => (best === null || option.priceMinor < best.priceMinor ? option : best),
    null,
  )

  const playable =
    previewUrl !== null
      ? {
          id: track.id,
          slug: track.slug,
          title: track.title,
          producerHandle: track.producer.handle,
          producerName: track.producer.displayName,
          artworkUrl,
          previewUrl,
          durationSeconds: track.durationSeconds,
          waveformPeaks: readWaveformPeaks(track.waveformPeaks),
          fromPriceMinor: cheapest?.priceMinor ?? null,
          currency: cheapest?.currency ?? 'EUR',
        }
      : null

  const sample = SAMPLE_DECLARATION[track.sampleDeclaration]

  return (
    <main id="main" className="shell-wide py-8">
      <nav className="mb-4 text-sm" aria-label="Breadcrumb">
        <Link href="/beats" className="hover:underline" style={{ color: 'var(--text-secondary)' }}>
          Beats
        </Link>
        <span className="mx-2" style={{ color: 'var(--text-muted)' }}>
          /
        </span>
        <span style={{ color: 'var(--text-muted)' }}>{track.title}</span>
      </nav>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)] lg:gap-8">
        <div className="flex flex-col gap-4">
          <div
            className="aspect-square w-full overflow-hidden rounded-[var(--radius-card)] border"
            style={{ backgroundColor: 'var(--surface-inset)', borderColor: 'var(--border-subtle)' }}
          >
            {artworkUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- artwork is already sized and served locally; the optimiser adds no value here
              <img src={artworkUrl} alt={`Artwork for ${track.title}`} className="size-full object-cover" />
            ) : null}
          </div>

          <section
            className="rounded-[var(--radius-card)] border p-4"
            style={{ backgroundColor: 'var(--surface-raised)', borderColor: 'var(--border-subtle)' }}
          >
            <h2 className="text-xs font-medium tracking-wide uppercase" style={{ color: 'var(--text-muted)' }}>
              Producer
            </h2>
            <div className="mt-3 flex items-center gap-3">
              <Avatar name={profile.displayName} src={avatarUrl} size="lg" />
              <div className="min-w-0">
                <Link
                  href={`/u/${profile.handle}`}
                  className="block truncate text-sm font-semibold hover:underline"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {profile.displayName}
                </Link>
                <span className="block truncate text-xs" style={{ color: 'var(--text-secondary)' }}>
                  @{profile.handleDisplay}
                </span>
              </div>
            </div>

            <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
              <Stat label="Followers" value={formatCount(profile.followerCount)} />
              <Stat label="Tracks" value={formatCount(profile.trackCount)} />
              <Stat label="Following" value={formatCount(profile.followingCount)} />
            </dl>

            {profile.profile?.city || profile.profile?.country ? (
              <p className="mt-3 text-xs" style={{ color: 'var(--text-muted)' }}>
                {[profile.profile.city, profile.profile.country].filter(Boolean).join(', ')}
              </p>
            ) : null}
          </section>
        </div>

        <div className="flex min-w-0 flex-col gap-6">
          <header className="flex flex-col gap-3">
            <h1
              className="text-2xl font-semibold tracking-tight sm:text-3xl"
              style={{ color: 'var(--text-primary)' }}
            >
              {track.title}
            </h1>
            <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
              by{' '}
              <Link href={`/u/${track.producer.handle}`} className="hover:underline" style={{ color: 'var(--accent)' }}>
                {track.producer.displayName}
              </Link>
            </p>

            <div className="flex flex-wrap items-center gap-2">
              {track.bpm !== null ? <Badge label={`${track.bpm} BPM`} /> : null}
              {track.musicalKey ? <Badge label={track.musicalKey} /> : null}
              {track.genre ? <Badge label={track.genre} /> : null}
              {track.subgenre ? <Badge label={track.subgenre} /> : null}
              {track.mood ? <Badge label={track.mood} /> : null}
              {track.durationSeconds !== null ? (
                <Badge label={formatDuration(track.durationSeconds)} />
              ) : null}
              {track.isExplicit ? <Badge label="Explicit" tone="warning" /> : null}
              {track.hasVocals ? <Badge label="Has vocals" /> : null}
            </div>

            <p className="text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
              {formatCount(track.playCount)} plays · {formatCount(track.saveCount)} saves ·{' '}
              {formatCount(track.likeCount)} likes · {formatCount(track.salesCount)} sales
            </p>
          </header>

          {playable ? (
            <TrackDetailPlayer track={playable} queue={[playable]} />
          ) : (
            <div
              className="rounded-[var(--radius-card)] border p-4 text-sm"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
            >
              {t.misc.noPreviewYet}
            </div>
          )}

          {track.description ? (
            <section>
              <h2 className="mb-2 text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                About this beat
              </h2>
              <p className="text-sm leading-relaxed whitespace-pre-line" style={{ color: 'var(--text-secondary)' }}>
                {track.description}
              </p>
            </section>
          ) : null}

          {track.instruments.length > 0 || track.tags.length > 0 ? (
            <section className="flex flex-col gap-3">
              {track.instruments.length > 0 ? (
                <div>
                  <h2 className="mb-2 text-xs font-medium tracking-wide uppercase" style={{ color: 'var(--text-muted)' }}>
                    Instruments
                  </h2>
                  <div className="flex flex-wrap gap-1.5">
                    {track.instruments.map((instrument) => (
                      <Badge key={instrument} label={instrument} />
                    ))}
                  </div>
                </div>
              ) : null}
              {track.tags.length > 0 ? (
                <div>
                  <h2 className="mb-2 text-xs font-medium tracking-wide uppercase" style={{ color: 'var(--text-muted)' }}>
                    Tags
                  </h2>
                  <div className="flex flex-wrap gap-1.5">
                    {track.tags.map((tag) => (
                      <Link
                        key={tag}
                        href={`/beats?q=${encodeURIComponent(tag)}`}
                        className="rounded-full border px-2.5 py-1 text-xs transition-colors"
                        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                      >
                        {tag}
                      </Link>
                    ))}
                  </div>
                </div>
              ) : null}
            </section>
          ) : null}

          <section
            className="rounded-[var(--radius-card)] border p-4"
            style={{ backgroundColor: 'var(--surface-inset)', borderColor: 'var(--border-subtle)' }}
          >
            <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              Sample clearance: {sample.label}
            </h2>
            <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
              {sample.detail}
            </p>
            {track.sampleNotes ? (
              <p className="mt-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
                Producer&rsquo;s note: {track.sampleNotes}
              </p>
            ) : null}
            <p className="mt-2 text-xs" style={{ color: 'var(--text-muted)' }}>
              {t.misc.sampleDeclaration}
            </p>
          </section>

          <section>
            <h2 className="mb-3 text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
              Licence options
            </h2>
            {/* At the point of decision, not on a help page nobody opens. */}
            <div className="mb-4">
              <LicenceExplainer hasExclusive={licenceOptions.some((option) => option.isExclusive)} />
            </div>
            <LicenceOptions
              options={licenceOptions}
              trackTitle={track.title}
              trackId={track.id}
              isSignedIn={actor !== null}
            />
          </section>

          {track.stems.length > 0 ? (
            <section>
              <h2 className="mb-2 text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Stems in this pack ({track.stems.length})
              </h2>
              <ul className="flex flex-wrap gap-1.5">
                {track.stems.map((stem) => (
                  <li key={stem.id}>
                    <Badge label={stem.name} />
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                {t.misc.stemsAfterPurchase}
              </p>
            </section>
          ) : null}

          {track.credits.length > 0 ? (
            <section>
              <h2 className="mb-2 text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Credits
              </h2>
              <ul className="flex flex-col gap-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
                {track.credits.map((credit) => (
                  <li key={credit.id} className="flex flex-wrap items-center gap-2">
                    {/* A credit may point at a RORO account instead of carrying a
                        name; in that case the role is all this page actually knows. */}
                    <span style={{ color: 'var(--text-primary)' }}>
                      {credit.externalName ?? 'Credited RORO member'}
                    </span>
                    <span>{credit.role}</span>
                    {credit.verification === 'SELF_REPORTED' ? (
                      <Badge label="Self-reported" size="sm" />
                    ) : credit.verification === 'DISPUTED' ? (
                      <Badge label="Disputed" tone="danger" size="sm" />
                    ) : (
                      <Badge label="Confirmed" tone="success" size="sm" />
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </div>

      {more.length > 0 ? (
        <section className="mt-12">
          <div className="mb-3 flex items-baseline justify-between gap-3">
            <h2 className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
              More from {track.producer.displayName}
            </h2>
            <Link href={`/u/${track.producer.handle}`} className="text-sm hover:underline" style={{ color: 'var(--accent)' }}>
              View storefront
            </Link>
          </div>
          <BeatGrid tracks={more} isSignedIn={actor !== null} />
        </section>
      ) : null}

      {similar.length > 0 ? (
        <section className="mt-12">
          <div className="mb-3 flex items-baseline justify-between gap-3">
            <h2 className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
              Similar beats{track.genre ? ` in ${track.genre}` : ''}
            </h2>
            {track.genre ? (
              <Link
                href={`/beats?genre=${encodeURIComponent(track.genre)}`}
                className="text-sm hover:underline"
                style={{ color: 'var(--accent)' }}
              >
                Browse {track.genre}
              </Link>
            ) : null}
          </div>
          <BeatGrid tracks={similar} isSignedIn={actor !== null} />
        </section>
      ) : null}
    </main>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[var(--radius-control)] p-2" style={{ backgroundColor: 'var(--surface-inset)' }}>
      <dt className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
        {label}
      </dt>
      <dd className="text-sm font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>
        {value}
      </dd>
    </div>
  )
}
