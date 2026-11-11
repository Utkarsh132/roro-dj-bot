import Link from 'next/link'
import { RichBody } from './rich-body'
import { CalendarCheck, Disc3, Music4, Sparkles, Users } from 'lucide-react'
import type { PostKind } from '@/generated/prisma'
import { formatDuration, formatRelativeTime } from '@/lib/cn'
import { Avatar, Badge, type BadgeTone } from '@/components/ui'
import type { PlayerTrack } from '@/components/player/player-store'
import { TrackPlayButton } from './track-play-button'
import { PostEngagement, type CommentView } from './post-engagement'
import { musicRoleLabel } from '@/lib/music-roles'

/**
 * One post in a feed.
 *
 * The card renders on the server; only the play button and the engagement bar
 * are client leaves. The `kind` decides the chrome — a new track gets a
 * playable row, a collab request gets the genres and tags the author is looking
 * for, an availability note gets a status badge — but the body, counts and
 * timestamp are the same stored columns in every case.
 */

export interface PostCardAuthor {
  id: string
  handle: string
  displayName: string
  avatarUrl: string | null
  city: string | null
  country: string | null
}

export interface PostCardTrack {
  slug: string
  title: string
  artworkUrl: string | null
  durationSeconds: number | null
  /** Null when the track has no public preview — then no play button is drawn. */
  playable: PlayerTrack | null
}

export interface PostCardData {
  id: string
  kind: PostKind
  /** Roles this post is about — who is wanted, or what is offered. */
  seekingRoles: string[]
  body: string | null
  createdAt: Date
  genres: string[]
  tags: string[]
  author: PostCardAuthor
  mediaUrls: string[]
  track: PostCardTrack | null
  likeCount: number
  commentCount: number
  saveCount: number
  shareCount: number
  viewerLiked: boolean
  viewerSaved: boolean
  comments: CommentView[]
  /** Discover only: why this post was chosen, in the service's own words. */
  reasons: { code: string; text: string }[]
}

const KIND_META: Record<PostKind, { label: string; tone: BadgeTone; icon: React.ReactNode } | null> = {
  TEXT: null,
  NEW_TRACK: { label: 'New track', tone: 'accent', icon: <Music4 aria-hidden="true" className="size-3" /> },
  RELEASE: { label: 'Release', tone: 'secondary', icon: <Disc3 aria-hidden="true" className="size-3" /> },
  COLLAB_REQUEST: {
    label: 'Looking to collaborate',
    tone: 'secondary',
    icon: <Users aria-hidden="true" className="size-3" />,
  },
  AVAILABILITY: {
    label: 'Availability',
    tone: 'success',
    icon: <CalendarCheck aria-hidden="true" className="size-3" />,
  },
  UPDATE: { label: 'Update', tone: 'neutral', icon: null },
}

export function PostCard({
  post,
  queue,
  signedIn,
  defaultCommentsOpen = false,
}: {
  post: PostCardData
  /** Every playable track on the page, so the player queue matches the view. */
  queue: PlayerTrack[]
  signedIn: boolean
  defaultCommentsOpen?: boolean
}) {
  const meta = KIND_META[post.kind]
  const location = [post.author.city, post.author.country].filter(Boolean).join(', ')

  return (
    <article
      className="edge-light reveal lift rounded-[var(--radius-card)] border p-4"
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
    >
      <header className="flex items-start gap-3">
        <Link href={`/u/${post.author.handle}`} className="shrink-0">
          <Avatar name={post.author.displayName} src={post.author.avatarUrl} size="md" />
        </Link>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <Link
              href={`/u/${post.author.handle}`}
              className="truncate text-sm font-semibold"
              style={{ color: 'var(--text-primary)' }}
            >
              {post.author.displayName}
            </Link>
            <span className="truncate text-xs" style={{ color: 'var(--text-muted)' }}>
              @{post.author.handle}
            </span>
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs" style={{ color: 'var(--text-muted)' }}>
            <time dateTime={post.createdAt.toISOString()}>{formatRelativeTime(post.createdAt)}</time>
            {location ? <span>· {location}</span> : null}
          </p>
        </div>
        {meta ? <Badge label={meta.label} tone={meta.tone} size="sm" icon={meta.icon} /> : null}
      </header>

      {post.reasons.length > 0 ? (
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {post.reasons.map((reason) => (
            <li
              key={reason.code}
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px]"
              style={{ backgroundColor: 'var(--secondary-soft)', color: 'var(--secondary)' }}
            >
              <Sparkles aria-hidden="true" className="size-3" />
              {reason.text}
            </li>
          ))}
        </ul>
      ) : null}

      {post.body ? <RichBody text={post.body} className="text-sm leading-relaxed whitespace-pre-wrap" /> : null}

      {post.track ? (
        <div
          className="mt-3 flex items-center gap-3 rounded-[var(--radius-card)] border p-3"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-inset)' }}
        >
          <div
            className="size-14 shrink-0 overflow-hidden rounded-[var(--radius-control)]"
            style={{ backgroundColor: 'var(--surface-sunken)' }}
          >
            {post.track.artworkUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- demo artwork is already sized and served locally
              <img src={post.track.artworkUrl} alt="" className="size-full object-cover" loading="lazy" />
            ) : null}
          </div>
          <div className="min-w-0 flex-1">
            <Link
              href={`/beats/${post.track.slug}`}
              className="block truncate text-sm font-semibold"
              style={{ color: 'var(--text-primary)' }}
            >
              {post.track.title}
            </Link>
            <p className="mt-0.5 text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
              {post.track.durationSeconds ? formatDuration(post.track.durationSeconds) : 'Track'}
            </p>
          </div>
          {post.track.playable ? (
            <TrackPlayButton track={post.track.playable} queue={queue} />
          ) : (
            <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
              No preview
            </span>
          )}
        </div>
      ) : null}

      {post.mediaUrls.length > 0 ? (
        <ul
          className={
            post.mediaUrls.length === 1
              ? 'mt-3 grid grid-cols-1 gap-2'
              : 'mt-3 grid grid-cols-2 gap-2'
          }
        >
          {post.mediaUrls.map((url) => (
            <li
              key={url}
              className="overflow-hidden rounded-[var(--radius-control)]"
              style={{ backgroundColor: 'var(--surface-inset)' }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- demo media is local and already sized */}
              <img src={url} alt="" className="max-h-96 w-full object-cover" loading="lazy" />
            </li>
          ))}
        </ul>
      ) : null}

      {post.genres.length > 0 || post.tags.length > 0 ? (
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {post.genres.map((genre) => (
            <li key={`genre-${genre}`}>
              <Badge label={genre} tone="neutral" size="sm" />
            </li>
          ))}
          {post.tags.map((tag) => (
            <li key={`tag-${tag}`}>
              <span
                className="inline-flex rounded-full px-2 py-0.5 text-[11px]"
                style={{ backgroundColor: 'var(--surface-inset)', color: 'var(--text-muted)' }}
              >
                #{tag}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {/* The roles, before the call to action. On a "looking for someone" post
          this is the actual content — the body is context around it. */}
      {post.seekingRoles.length > 0 ? (
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {post.seekingRoles.map((key) => (
            <li key={key}>
              <span
                className="inline-flex items-center gap-1 rounded-[var(--radius-pill)] px-2.5 py-1 text-xs font-semibold"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
              >
                {post.kind === 'COLLAB_REQUEST' ? 'Wanted' : 'Offering'}
                <span style={{ opacity: 0.75 }}>·</span>
                {musicRoleLabel(key)}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {post.kind === 'COLLAB_REQUEST' || post.kind === 'AVAILABILITY' ? (
        <Link
          href={`/u/${post.author.handle}`}
          className="mt-3 inline-flex h-9 items-center rounded-[var(--radius-control)] border px-3 text-xs font-semibold"
          style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
        >
          {post.kind === 'COLLAB_REQUEST' ? 'View profile to collaborate' : 'View storefront'}
        </Link>
      ) : null}

      <PostEngagement
        postId={post.id}
        permalink={`/feed/${post.id}`}
        signedIn={signedIn}
        likeCount={post.likeCount}
        commentCount={post.commentCount}
        saveCount={post.saveCount}
        shareCount={post.shareCount}
        viewerLiked={post.viewerLiked}
        viewerSaved={post.viewerSaved}
        comments={post.comments}
        defaultOpen={defaultCommentsOpen}
      />
    </article>
  )
}
