import Link from 'next/link'
import { notFound } from 'next/navigation'
import type { Metadata } from 'next'
import { Star } from 'lucide-react'
import { getCurrentUser } from '@/lib/auth'
import { LanguageSwitcher } from '@/components/layout/language-switcher'
import { getDictionary, getLocale } from '@/lib/i18n/server'
import { isAppError } from '@/lib/errors'
import { db } from '@/lib/db'
import { resolveAssetUrls } from '@/lib/asset-url'
import { formatCount, formatRelativeTime } from '@/lib/cn'
import type { Currency } from '@/lib/money'
import { getPublicProfile } from '@/server/services/user-service'
import { listTracks, type TrackSummary } from '@/server/services/track-service'
import { userMedia } from '@/server/services/feed-service'
import { MediaGrid, type MediaGridItem } from '@/components/discover/media-grid'
import { listServices } from '@/server/services/service-service'
import { listReviewsForUser, type RatingBreakdown } from '@/server/services/review-service'
import { Avatar, Badge, Price } from '@/components/ui'
import { BeatGrid } from '@/components/beats/beat-grid'
import type { BeatCardTrack } from '@/components/beats/beat-card'
import { StorefrontHeader } from '@/components/profile/storefront-header'
import { cheapestLicenceOptionIds } from '@/app/beats/cheapest-licence'

interface PageProps {
  params: Promise<{ handle: string }>
}

const RATING_FORMAT = new Intl.NumberFormat('en-GB', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
})

async function loadProfile(handle: string) {
  const actor = await getCurrentUser()
  try {
    return { actor, profile: await getPublicProfile(actor, handle) }
  } catch (error) {
    if (isAppError(error) && error.code === 'NOT_FOUND') notFound()
    throw error
  }
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { handle } = await params
  const { profile } = await loadProfile(handle)
  return {
    title: `${profile.displayName} (@${profile.handleDisplay})`,
    description: profile.profile?.tagline ?? `${profile.displayName} on RORO.`,
    // Self-referencing, overriding the root layout's inherited
    // `canonical: '/'`. Without it every one of these pages tells a crawler
    // it is a duplicate of the home page, while `app/sitemap.ts` submits it
    // as a URL worth indexing.
    // `profile.handle` rather than the requested `handle`: the route is
    // case-insensitive, so /u/Nova and /u/nova are the same page and must
    // canonicalise to one spelling.
    alternates: { canonical: `/u/${profile.handle}` },
  }
}

/** Same rule as the marketplace grid: no playable preview, no card. */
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

export default async function StorefrontPage({ params }: PageProps) {
  const { handle } = await params
  const { actor, profile } = await loadProfile(handle)
  const [locale, t] = await Promise.all([getLocale(), getDictionary()])

  const [trackPage, servicePage, reviewPage] = await Promise.all([
    listTracks(actor, { producerId: profile.id, sort: 'newest', limit: 24 }),
    listServices({ providerId: profile.id, limit: 12 }),
    listReviewsForUser(actor, { subjectId: profile.id, limit: 10 }),
  ])

  // The grid of this person's posts. The visibility predicate inside userMedia
  // is the same one the feed uses, so a private account's grid is empty to a
  // stranger and full to an accepted connection without this page knowing the
  // rule — and beats below stay visible either way, which is the point of
  // gating the social surface rather than the catalogue.
  const postMedia = await userMedia(actor, profile.id, { limit: 36 })
  const postUrls = await resolveAssetUrls(postMedia.map((item) => item.assetId))
  const postTiles: MediaGridItem[] = postMedia.flatMap((item) => {
    const url = postUrls.get(item.assetId)
    if (!url) return []
    return [
      {
        postId: item.postId,
        url,
        authorHandle: item.authorHandle,
        authorName: item.authorName,
        caption: item.caption,
        mediaCount: item.mediaCount,
      },
    ]
  })

  const beats = await toBeatCards(trackPage.items)

  // Review rows carry only author ids; names and avatars are one batched read
  // rather than a query per review.
  const authors = await db.user.findMany({
    where: { id: { in: [...new Set(reviewPage.items.map((review) => review.authorId))] } },
    select: { id: true, handle: true, displayName: true, profile: { select: { avatarAssetId: true } } },
  })
  const authorMap = new Map(authors.map((author) => [author.id, author]))

  const urls = await resolveAssetUrls([
    profile.profile?.avatarAssetId,
    profile.profile?.bannerAssetId,
    ...authors.map((author) => author.profile?.avatarAssetId),
    ...servicePage.items.flatMap((service) => service.images.map((image) => image.assetId)),
  ])

  const location = [profile.profile?.city, profile.profile?.country].filter(Boolean).join(', ')

  return (
    <main id="main" className="shell-wide px-4 py-6 sm:px-6 sm:py-8">
      <StorefrontHeader
        userId={profile.id}
        displayName={profile.displayName}
        handleDisplay={profile.handleDisplay}
        avatarUrl={profile.profile?.avatarAssetId ? (urls.get(profile.profile.avatarAssetId) ?? null) : null}
        bannerUrl={profile.profile?.bannerAssetId ? (urls.get(profile.profile.bannerAssetId) ?? null) : null}
        tagline={profile.profile?.tagline ?? null}
        bio={profile.profile?.bio ?? null}
        location={location.length > 0 ? location : null}
        availability={profile.profile?.availability ?? null}
        availabilityNote={profile.profile?.availabilityNote ?? null}
        responseTimeHours={profile.profile?.responseTimeHours ?? null}
        followerCount={profile.followerCount}
        followingCount={profile.followingCount}
        trackCount={profile.trackCount}
        musicRoles={profile.profile?.musicRoles ?? []}
        gemaStatus={profile.profile?.gemaStatus ?? 'UNDISCLOSED'}
        gemaIpiNumber={profile.profile?.gemaIpiNumber ?? null}
        genres={profile.profile?.genres ?? []}
        skills={profile.profile?.skills ?? []}
        instruments={profile.profile?.instruments ?? []}
        badges={profile.badges}
        socialLinks={profile.profile?.socialLinks ?? []}
        isSelf={profile.viewer.isSelf}
        isFollowing={profile.viewer.isFollowing}
        isConnected={profile.viewer.isConnected}
        isSignedIn={actor !== null}
        controls={
          profile.viewer.isSelf ? (
            <>
              <LanguageSwitcher locale={locale} label={t.nav.language} />

            </>
          ) : null
        }
      />

      {/* Posts first, as on the products this page is modelled on: the grid is
          what a profile is, and the catalogue follows it. */}
      <section className="mt-10">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t.social.posts} ({postTiles.length})
          </h2>
          {profile.viewer.isSelf ? (
            <Link href="/feed" className="profile-action">
              {t.social.writePost}
            </Link>
          ) : null}
        </div>
        {postTiles.length > 0 ? (
          <MediaGrid items={postTiles} />
        ) : (
          <EmptyPanel
            title={profile.viewer.isSelf ? t.social.noPostsSelf : t.social.noPostsOther}
            body={
              profile.viewer.isSelf
                ? 'Posts with an image show up here as a grid.'
                : 'When they post something with an image, it appears here.'
            }
          />
        )}
      </section>

      <section className="mt-10">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t.social.beats} ({formatCount(profile.trackCount)})
          </h2>
          {profile.viewer.isSelf ? (
            <Link href="/app/tracks/new" className="profile-action">
              {t.social.uploadBeat}
            </Link>
          ) : null}
        </div>
        {beats.length > 0 ? (
          <BeatGrid tracks={beats} isSignedIn={actor !== null} />
        ) : (
          <EmptyPanel
            title={t.social.noBeatsTitle}
            body={`${profile.displayName} has not published any beats to the marketplace.`}
          />
        )}
      </section>

      <section className="mt-10">
        <h2 className="mb-3 text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
          {t.social.services} ({servicePage.items.length})
        </h2>
        {servicePage.items.length > 0 ? (
          <div className="grid gap-3 lg:grid-cols-2">
            {servicePage.items.map((service) => {
              const imageId = service.images[0]?.assetId
              const imageUrl = imageId ? (urls.get(imageId) ?? null) : null

              return (
                <article
                  key={service.id}
                  className="flex flex-col overflow-hidden rounded-[var(--radius-card)] border"
                  style={{ backgroundColor: 'var(--surface-raised)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex gap-3 p-4">
                    {imageUrl ? (
                      <div
                        className="size-20 shrink-0 overflow-hidden rounded-[var(--radius-control)]"
                        style={{ backgroundColor: 'var(--surface-inset)' }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element -- served locally at its final size */}
                        <img src={imageUrl} alt="" className="size-full object-cover" />
                      </div>
                    ) : null}
                    <div className="min-w-0 flex-1">
                      <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {service.title}
                      </h3>
                      <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                        {service.category} · delivers in {service.deliveryDays}{' '}
                        {service.deliveryDays === 1 ? 'day' : 'days'} · {formatCount(service.orderCount)}{' '}
                        orders
                      </p>
                      <p className="mt-2 line-clamp-3 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                        {service.description}
                      </p>
                      <div className="mt-2 flex items-baseline gap-1.5">
                        <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                          From
                        </span>
                        <Price
                          amountMinor={service.fromPriceMinor}
                          currency={service.currency as Currency}
                          size="md"
                          tone="accent"
                          compact
                        />
                      </div>
                    </div>
                  </div>

                  {service.packages.length > 0 ? (
                    // Package tiers scroll inside the card so a three-tier row
                    // never widens the page on a phone.
                    <div className="scroll-x border-t px-4 py-3" style={{ borderColor: 'var(--border-subtle)' }}>
                      <div className="flex gap-2">
                        {service.packages.map((pkg) => (
                          <div
                            key={pkg.id}
                            className="w-52 shrink-0 rounded-[var(--radius-control)] p-3"
                            style={{ backgroundColor: 'var(--surface-inset)' }}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <Badge label={pkg.tier} size="sm" />
                              <Price
                                amountMinor={pkg.priceMinor}
                                currency={pkg.currency as Currency}
                                size="sm"
                                compact
                              />
                            </div>
                            <p className="mt-1.5 text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
                              {pkg.name}
                            </p>
                            <p className="mt-1 line-clamp-2 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                              {pkg.description}
                            </p>
                            <p className="mt-1.5 text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                              {pkg.deliveryDays} {pkg.deliveryDays === 1 ? 'day' : 'days'} ·{' '}
                              {pkg.revisions} {pkg.revisions === 1 ? 'revision' : 'revisions'} ·{' '}
                              {pkg.includesStems ? 'stems included' : 'no stems'}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </article>
              )
            })}
          </div>
        ) : (
          <EmptyPanel
            title={t.social.noServicesTitle}
            body={`${profile.displayName} is not offering paid services on RORO right now.`}
          />
        )}
      </section>

      <section className="mt-10">
        <h2 className="mb-3 text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
          {t.social.reviews} ({formatCount(reviewPage.breakdown.count)})
        </h2>

        {reviewPage.breakdown.count > 0 ? (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
            <RatingSummary breakdown={reviewPage.breakdown} />

            <ul className="flex flex-col gap-3">
              {reviewPage.items.map((review) => {
                const author = authorMap.get(review.authorId)
                const avatarId = author?.profile?.avatarAssetId
                return (
                  <li
                    key={review.id}
                    className="rounded-[var(--radius-card)] border p-4"
                    style={{ backgroundColor: 'var(--surface-raised)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="flex items-start gap-3">
                      <Avatar
                        name={author?.displayName ?? 'Former member'}
                        src={avatarId ? (urls.get(avatarId) ?? null) : null}
                        size="sm"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          {author ? (
                            <Link
                              href={`/u/${author.handle}`}
                              className="text-sm font-semibold hover:underline"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              {author.displayName}
                            </Link>
                          ) : (
                            <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                              Former member
                            </span>
                          )}
                          <Stars rating={review.rating} />
                          {review.isVerifiedPurchase ? (
                            <Badge label="Verified purchase" tone="success" size="sm" />
                          ) : null}
                          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                            {formatRelativeTime(review.createdAt)}
                          </span>
                        </div>

                        {review.body ? (
                          <p className="mt-2 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                            {review.body}
                          </p>
                        ) : null}

                        <div
                          className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {review.communication !== null ? <span>Communication {review.communication}/5</span> : null}
                          {review.quality !== null ? <span>Quality {review.quality}/5</span> : null}
                          {review.deadlines !== null ? <span>Deadlines {review.deadlines}/5</span> : null}
                        </div>

                        {review.response ? (
                          <div
                            className="mt-3 rounded-[var(--radius-control)] p-3"
                            style={{ backgroundColor: 'var(--surface-inset)' }}
                          >
                            <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                              Reply from {profile.displayName}
                            </p>
                            <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                              {review.response}
                            </p>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
          </div>
        ) : (
          <EmptyPanel
            title={t.social.noReviewsTitle}
            body={`${profile.displayName} has not been reviewed on RORO.`}
          />
        )}
      </section>
    </main>
  )
}

function RatingSummary({ breakdown }: { breakdown: RatingBreakdown }) {
  const scores = [5, 4, 3, 2, 1] as const

  return (
    <div
      className="h-fit rounded-[var(--radius-card)] border p-4"
      style={{ backgroundColor: 'var(--surface-raised)', borderColor: 'var(--border-subtle)' }}
    >
      <div className="flex items-baseline gap-2">
        <span className="text-3xl font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>
          {breakdown.average !== null ? RATING_FORMAT.format(breakdown.average) : '—'}
        </span>
        <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>
          from {formatCount(breakdown.count)} {breakdown.count === 1 ? 'review' : 'reviews'}
        </span>
      </div>
      <p className="mt-1 text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
        {formatCount(breakdown.verifiedCount)} from verified purchases
      </p>

      <ul className="mt-4 flex flex-col gap-1.5">
        {scores.map((score) => {
          const value = breakdown.distribution[score]
          const share = breakdown.count > 0 ? (value / breakdown.count) * 100 : 0
          return (
            <li key={score} className="flex items-center gap-2">
              <span className="w-8 text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {score}★
              </span>
              <span
                className="h-2 flex-1 overflow-hidden rounded-[var(--radius-pill)]"
                style={{ backgroundColor: 'var(--surface-inset)' }}
              >
                <span
                  className="block h-full rounded-[var(--radius-pill)]"
                  style={{ width: `${share}%`, backgroundColor: 'var(--accent)' }}
                />
              </span>
              <span className="w-8 text-right text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {value}
              </span>
            </li>
          )
        })}
      </ul>

      <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
        <SubScore label="Communication" value={breakdown.communication} />
        <SubScore label="Quality" value={breakdown.quality} />
        <SubScore label="Deadlines" value={breakdown.deadlines} />
      </dl>
    </div>
  )
}

function SubScore({ label, value }: { label: string; value: number | null }) {
  return (
    <div className="rounded-[var(--radius-control)] p-2" style={{ backgroundColor: 'var(--surface-inset)' }}>
      <dt className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
        {label}
      </dt>
      <dd className="text-sm font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>
        {value !== null ? RATING_FORMAT.format(value) : 'Not rated'}
      </dd>
    </div>
  )
}

function Stars({ rating }: { rating: number }) {
  return (
    <span className="inline-flex items-center gap-0.5" aria-label={`${rating} out of 5`}>
      {[1, 2, 3, 4, 5].map((star) => (
        <Star
          key={star}
          aria-hidden="true"
          className="size-3.5"
          style={{ color: star <= rating ? 'var(--accent)' : 'var(--text-muted)' }}
          fill={star <= rating ? 'currentColor' : 'none'}
        />
      ))}
    </span>
  )
}

function EmptyPanel({ title, body }: { title: string; body: string }) {
  return (
    <div
      className="rounded-[var(--radius-card)] border p-8 text-center"
      style={{ borderColor: 'var(--border-subtle)' }}
    >
      <p className="font-medium" style={{ color: 'var(--text-primary)' }}>
        {title}
      </p>
      <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
        {body}
      </p>
    </div>
  )
}
