import Link from 'next/link'
import { MapPin, Clock } from 'lucide-react'
import type { Availability, BadgeKind } from '@/generated/prisma'
import { Avatar, Badge, type AvatarAvailability } from '@/components/ui'
import { AvatarEditor } from './avatar-editor'
import { SignOutButton } from './sign-out-button'
import { ShareProfileButton } from './share-profile-button'
import { formatCount } from '@/lib/cn'
import { StorefrontActions } from './storefront-actions'
import type { GemaStatus } from '@/generated/prisma'
import { GEMA_STATUS_META, formatIpi } from '@/lib/gema'
import { musicRoleLabel } from '@/lib/music-roles'

/**
 * The top of a producer's storefront.
 *
 * Presentational: every value is passed in already resolved, so the header does
 * not know how a URL was signed or how a count was aggregated. The relationship
 * buttons are the one interactive part, and they live in their own client leaf.
 */

export interface StorefrontHeaderProps {
  /** The profile owner's id — the only thing a follow or message request sends. */
  userId: string
  displayName: string
  handleDisplay: string
  avatarUrl: string | null
  bannerUrl: string | null
  tagline: string | null
  bio: string | null
  location: string | null
  availability: Availability | null
  availabilityNote: string | null
  responseTimeHours: number | null
  followerCount: number
  followingCount: number
  trackCount: number
  genres: string[]
  /** Closed-set role keys — what this person actually does. */
  musicRoles: string[]
  gemaStatus: GemaStatus
  gemaIpiNumber: string | null
  skills: string[]
  instruments: string[]
  badges: BadgeKind[]
  socialLinks: Array<{ platform: string; url: string }>
  isSelf: boolean
  /** Language controls, rendered on a phone where the header omits them. */
  controls?: React.ReactNode
  isFollowing: boolean
  isConnected: boolean
  isSignedIn: boolean
}

const AVAILABILITY_LABEL: Record<Availability, string> = {
  AVAILABLE: 'Available for work',
  LIMITED: 'Limited availability',
  UNAVAILABLE: 'Not taking work',
  VACATION: 'On vacation',
  CUSTOM: 'Availability',
}

const AVAILABILITY_DOT: Record<Availability, AvatarAvailability> = {
  AVAILABLE: 'available',
  LIMITED: 'busy',
  UNAVAILABLE: 'offline',
  VACATION: 'offline',
  CUSTOM: 'busy',
}

const AVAILABILITY_TONE: Record<Availability, 'success' | 'warning' | 'neutral'> = {
  AVAILABLE: 'success',
  LIMITED: 'warning',
  UNAVAILABLE: 'neutral',
  VACATION: 'neutral',
  CUSTOM: 'neutral',
}

export function StorefrontHeader(props: StorefrontHeaderProps) {
  const {
    userId,
    displayName,
    handleDisplay,
    avatarUrl,
    bannerUrl,
    tagline,
    bio,
    location,
    availability,
    availabilityNote,
    responseTimeHours,
    followerCount,
    followingCount,
    trackCount,
    genres,
    musicRoles,
    gemaStatus,
    gemaIpiNumber,
    skills,
    instruments,
    badges,
    socialLinks,
    isSelf,
    controls,
    isFollowing,
    isConnected,
    isSignedIn,
  } = props

  const skillTags = [...new Set([...genres, ...skills, ...instruments])]
  // Roles are kept separate from the free-text tags on purpose: they come from
  // a closed set, they are what search matches on, and burying "mastering
  // engineer" in a row of genre chips loses exactly the thing someone hiring is
  // scanning for.
  const roles = musicRoles.map((key) => musicRoleLabel(key))
  const gema = GEMA_STATUS_META[gemaStatus]

  return (
    <header className="flex flex-col">
      {/* The cover and identity have separate rows so names and badges never
          cross the cover edge. Without an image, use a compact tinted band. */}
      <div
        className={
          bannerUrl
            ? 'h-24 w-full overflow-hidden rounded-[var(--radius-card)] sm:h-36'
            : 'h-16 w-full overflow-hidden rounded-[var(--radius-card)] sm:h-24'
        }
        style={
          bannerUrl
            ? { backgroundColor: 'var(--surface-inset)' }
            : {
                background:
                  'linear-gradient(120deg, color-mix(in oklab, var(--accent) 26%, var(--surface-inset)), color-mix(in oklab, var(--secondary) 22%, var(--surface-inset)))',
              }
        }
      >
        {bannerUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- banner is served locally at its final size
          <img src={bannerUrl} alt="" className="size-full object-cover" />
        ) : null}
      </div>
      <div className="mt-4 flex flex-col gap-4 px-1 sm:mt-5 sm:flex-row sm:items-start sm:gap-5">
        <div
          className="w-fit shrink-0 rounded-full p-1"
          style={{ backgroundColor: 'var(--surface-base)' }}
        >
          {isSelf ? (
            // The camera badge replaces the availability dot on your own avatar.
            <AvatarEditor name={displayName} src={avatarUrl} />
          ) : (
            <Avatar
              name={displayName}
              src={avatarUrl}
              size="lg"
              {...(availability ? { availability: AVAILABILITY_DOT[availability] } : {})}
              {...(availability
                ? {
                    availabilityLabel:
                      availability === 'CUSTOM' && availabilityNote
                        ? availabilityNote
                        : AVAILABILITY_LABEL[availability],
                  }
                : {})}
            />
          )}
        </div>

        <div className="min-w-0 flex-1 pb-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="min-w-0 text-2xl font-semibold tracking-tight [overflow-wrap:anywhere]" style={{ color: 'var(--text-primary)' }}>
              {displayName}
            </h1>
            {badges.map((badge) => (
              <Badge key={badge} label={badge.replaceAll('_', ' ').toLowerCase()} tone="secondary" />
            ))}
          </div>
          <p className="text-sm [overflow-wrap:anywhere]" style={{ color: 'var(--text-secondary)' }}>
            @{handleDisplay}
          </p>
          {tagline ? (
            <p className="mt-1 text-sm [overflow-wrap:anywhere]" style={{ color: 'var(--text-primary)' }}>
              {tagline}
            </p>
          ) : null}
        </div>
      </div>

      {roles.length > 0 || gemaStatus !== 'UNDISCLOSED' ? (
        <div className="mt-4 flex flex-wrap items-center gap-1.5 px-1">
          {roles.map((role) => (
            <span
              key={role}
              className="rounded-[var(--radius-pill)] px-2.5 py-1 text-xs font-semibold"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
            >
              {role}
            </span>
          ))}
          {gemaStatus !== 'UNDISCLOSED' ? (
            // Labelled "self-declared" wherever it appears. RORO cannot check
            // GEMA's register, and showing an unverified claim as a fact is
            // worse than not showing it — a buyer would rely on it.
            <span
              className="rounded-[var(--radius-pill)] border px-2.5 py-1 text-xs font-medium"
              style={{
                borderColor: 'var(--border-strong)',
                color: 'var(--text-secondary)',
              }}
              title={`${gema.buyerNote} Self-declared; not verified by RORO.`}
            >
              {gema.label}
              {gemaIpiNumber ? ` · IPI ${formatIpi(gemaIpiNumber)}` : ''}
              <span style={{ color: 'var(--text-muted)' }}> · self-declared</span>
            </span>
          ) : null}
        </div>
      ) : null}

      <div className="mt-4 flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
            <span className="tabular-nums" style={{ color: 'var(--text-secondary)' }}>
              <strong style={{ color: 'var(--text-primary)' }}>{formatCount(followerCount)}</strong>{' '}
              followers
            </span>
            <span className="tabular-nums" style={{ color: 'var(--text-secondary)' }}>
              <strong style={{ color: 'var(--text-primary)' }}>{formatCount(followingCount)}</strong>{' '}
              following
            </span>
            <span className="tabular-nums" style={{ color: 'var(--text-secondary)' }}>
              <strong style={{ color: 'var(--text-primary)' }}>{formatCount(trackCount)}</strong> published
              tracks
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
            {availability ? (
              <Badge
                label={
                  availability === 'CUSTOM' && availabilityNote
                    ? availabilityNote
                    : AVAILABILITY_LABEL[availability]
                }
                tone={AVAILABILITY_TONE[availability]}
              />
            ) : null}
            {location ? (
              <span className="inline-flex items-center gap-1">
                <MapPin className="size-3.5" aria-hidden="true" />
                {location}
              </span>
            ) : null}
            {responseTimeHours !== null ? (
              <span className="inline-flex items-center gap-1">
                <Clock className="size-3.5" aria-hidden="true" />
                Typically responds in {responseTimeHours}h
              </span>
            ) : null}
          </div>

          {availability === 'CUSTOM' || !availabilityNote ? null : (
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {availabilityNote}
            </p>
          )}

          {bio ? (
            <p
              className="max-w-[70ch] text-sm leading-relaxed whitespace-pre-line"
              style={{ color: 'var(--text-secondary)' }}
            >
              {bio}
            </p>
          ) : null}

          {skillTags.length > 0 ? (
            <ul className="flex flex-wrap gap-1.5">
              {skillTags.map((tag) => (
                <li key={tag}>
                  <Badge label={tag} />
                </li>
              ))}
            </ul>
          ) : null}

          {socialLinks.length > 0 ? (
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
              {socialLinks.map((link) => (
                <li key={`${link.platform}-${link.url}`}>
                  <a
                    href={link.url}
                    rel="nofollow noopener noreferrer"
                    target="_blank"
                    className="hover:underline"
                    style={{ color: 'var(--accent)' }}
                  >
                    {link.platform}
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        {isSelf ? (
          // Your own profile is where you expect to change your own profile.
          // Both of these already existed — editing lived at /app/settings and
          // posting a story only on /feed — but neither was reachable from
          // here, which is the one page where you go looking for them. A
          // sentence describing the page is not a substitute for the controls
          // it is describing.
          // Instagram's arrangement: one primary action, then a grid of
          // equal secondary ones. Every control is the same height and the
          // same type size — the previous version mixed two button sizes in
          // adjacent rows, which is what read as broken alignment rather than
          // any spacing value being wrong. Two columns on a phone so each
          // target stays wide enough for a thumb, four when there is room.
          // Instagram's row: edit, share, and nothing else. Everything that
          // creates something has moved to the section it belongs in — a beat
          // button next to the beats, a post button next to the posts — so
          // this row is about the profile itself rather than a menu of every
          // action in the product.
          //
          // "Change photo" is gone: tapping the avatar already does it, and
          // editing lives in Edit profile too. Three routes to one action is
          // how a page ends up looking like a control panel.
          <div className="flex w-full flex-wrap gap-2 lg:w-72 lg:shrink-0">
            <Link href="/app/settings" className="profile-action profile-action--primary flex-1">
              Edit profile
            </Link>
            <ShareProfileButton handle={handleDisplay} />
            <SignOutButton />
            {/* Phones only: the header drops these to stay inside the
                viewport, and this page is one tap from the bottom bar. */}
            <span className="flex w-full items-center gap-2 md:hidden">{controls}</span>
          </div>
        ) : (
          <div className="lg:w-72 lg:shrink-0">
            <StorefrontActions
              userId={userId}
              displayName={displayName}
              isFollowing={isFollowing}
              isConnected={isConnected}
              isSignedIn={isSignedIn}
            />
          </div>
        )}
      </div>
    </header>
  )
}
