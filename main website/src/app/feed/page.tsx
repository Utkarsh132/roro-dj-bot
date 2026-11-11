import Link from 'next/link'
import type { Metadata } from 'next'
import { getDictionary } from '@/lib/i18n/server'
import { LogIn, Rss } from 'lucide-react'
import { getCurrentUser } from '@/lib/auth'
import { discoverFeed, followingFeed } from '@/server/services/feed-service'
import { EmptyState } from '@/components/ui'
import { PostCard, type PostCardData } from '@/components/feed/post-card'
import { buildPostCards, playableQueue, type PostReason } from '@/components/feed/post-data'
import { PostComposer } from '@/components/feed/post-composer'
import { StoryRail, type StoryRailItem } from '@/components/feed/story-rail'
import { PointerGlow } from '@/components/feed/pointer-glow'
import { Aurora } from '@/components/feed/aurora'
import { FeedRail } from '@/components/feed/feed-rail'
import { getStoryRails } from '@/server/services/story-service'
import { resolveAssetUrls } from '@/lib/asset-url'
import { db } from '@/lib/db'

export const metadata: Metadata = {
  title: 'Feed',
  description: 'What the people you follow are posting, and who else is worth hearing.',
  // The root layout sets `canonical: '/'`, and metadata is inherited, so a
  // page without this line tells a crawler it is a duplicate of the home
  // page — while the sitemap simultaneously recommends this URL. Every route
  // listed in `app/sitemap.ts` needs its own.
  alternates: { canonical: '/feed' },
}

export const dynamic = 'force-dynamic'

type FeedTab = 'following' | 'discover'

interface PageProps {
  // The tab lives in the URL so a feed view is shareable and the back button
  // walks the tabs, exactly as the filters on /beats do.
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

export default async function FeedPage({ searchParams }: PageProps) {
  const t = await getDictionary()
  const params = await searchParams
  const actor = await getCurrentUser()

  // A signed-out visitor has nobody to follow, so discover is the only feed
  // that can mean anything to them.
  const requested = first(params.tab)
  const tab: FeedTab = !actor ? 'discover' : requested === 'discover' ? 'discover' : 'following'

  let cards: PostCardData[]
  let nextCursor: string | null = null

  if (tab === 'following' && actor) {
    const page = await followingFeed(actor, { cursor: first(params.cursor), limit: 20 })
    cards = await buildPostCards(actor, page.items)
    nextCursor = page.nextCursor
  } else {
    const items = await discoverFeed(actor, { limit: 20 })
    const reasons = new Map<string, PostReason[]>(
      items.map((item) => [item.post.id, item.reasons.map((reason) => ({ code: reason.code, text: reason.text }))]),
    )
    cards = await buildPostCards(
      actor,
      items.map((item) => item.post),
      reasons,
    )
  }

  const queue = playableQueue(cards)

  // Rail content. Both queries are cheap, indexed and filtered to rows that
  // actually have something to show — a tag with no posts or a producer with no
  // followers is noise, not a suggestion. Run alongside the story rails rather
  // than in series so the extra column costs no extra round trip.
  const [railTags, railProducers] = await Promise.all([
    db.hashtag.findMany({
      where: { postCount: { gt: 0 } },
      orderBy: [{ postCount: 'desc' }, { tag: 'asc' }],
      take: 12,
      select: { tag: true, label: true, postCount: true },
    }),
    db.user.findMany({
      where: {
        role: { in: ['PRODUCER', 'BOTH'] },
        status: 'ACTIVE',
        deletedAt: null,
        // Never suggest the reader to themselves.
        ...(actor ? { id: { not: actor.id } } : {}),
      },
      orderBy: { followerCount: 'desc' },
      take: 6,
      select: {
        handle: true,
        displayName: true,
        followerCount: true,
        profile: { select: { city: true } },
      },
    }),
  ])

  const railData = await getStoryRails(actor)
  const storyAssetIds = railData.flatMap((rail) => [
    rail.author.avatarAssetId,
    ...rail.stories.map((story) => story.assetId),
  ])
  const storyUrls = await resolveAssetUrls(storyAssetIds)
  const rails: StoryRailItem[] = railData.map((rail) => ({
    author: {
      id: rail.author.id,
      handle: rail.author.handle,
      displayName: rail.author.displayName,
      avatarUrl: rail.author.avatarAssetId ? (storyUrls.get(rail.author.avatarAssetId) ?? null) : null,
    },
    hasUnseen: rail.hasUnseen,
    isSelf: actor !== null && rail.author.id === actor.id,
    stories: rail.stories.map((story) => ({
      id: story.id,
      caption: story.caption,
      background: story.background,
      imageUrl: story.assetId ? (storyUrls.get(story.assetId) ?? null) : null,
      viewCount: story.viewCount,
      createdAt: story.createdAt.toISOString(),
      seen: story.seen,
    })),
  }))

  // Track-shaped posts require a track, so the composer only offers the
  // author's own published ones.
  const composerTracks = actor
    ? await db.track.findMany({
        where: { producerId: actor.id, status: 'PUBLISHED', deletedAt: null },
        orderBy: { publishedAt: 'desc' },
        take: 50,
        select: { id: true, title: true },
      })
    : []

  return (
    <PointerGlow>
      <Aurora />
    <main id="main" className="shell-wide py-8">
      <header className="mb-6">
        <div className="flex items-center gap-3">
          <h1 className="feed-title shout neon">{t.social.feedTitle}</h1>
          <span
            className="live-dot mt-2 size-2 shrink-0 rounded-full"
            style={{ backgroundColor: 'var(--accent)' }}
            aria-hidden
          />
        </div>
        <p
          className="mt-1 font-mono text-[10px] tracking-[0.28em] uppercase"
          style={{ color: 'var(--accent)' }}
        >
          After hours · 124 BPM
        </p>
        <p className="mt-2 max-w-md text-sm" style={{ color: 'var(--text-secondary)' }}>
          {t.social.feedBlurb}
        </p>
      </header>

      <StoryRail rails={rails} canPost={Boolean(actor)} />

      {/* One centred column until xl, then a reading column plus a rail.
          minmax(0,…) rather than a bare track size so a long unbroken word
          in a post cannot force the column wider than its share. */}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,720px)_320px] xl:justify-center">
        <div className="min-w-0">

      {actor ? <PostComposer displayName={actor.displayName} tracks={composerTracks} /> : null}

      {actor ? (
        <div className="mb-5 flex gap-2">
          <TabLink href="/feed" active={tab === 'following'}>
            {t.social.tabFollowing}
          </TabLink>
          <TabLink href="/feed?tab=discover" active={tab === 'discover'}>
            {t.social.tabDiscover}
          </TabLink>
        </div>
      ) : (
        <div
          className="mb-5 flex flex-col gap-3 rounded-[var(--radius-card)] border p-4 sm:flex-row sm:items-center sm:justify-between"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
        >
          <div className="min-w-0">
            <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              You are reading the discover feed
            </p>
            <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
              Sign in to follow people, like, comment and save posts.
            </p>
          </div>
          <Link
            href="/signin"
            className="inline-flex h-10 shrink-0 items-center gap-2 rounded-[var(--radius-control)] px-4 text-sm font-semibold"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
          >
            <LogIn aria-hidden="true" className="size-4" />
            Sign in
          </Link>
        </div>
      )}

      {cards.length === 0 ? (
        <div
          className="rounded-[var(--radius-card)] border"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
        >
          <EmptyState
            icon={<Rss aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />}
            title={tab === 'following' ? t.social.feedEmptyFollowing : t.social.feedEmptyDiscover}
            description={
              tab === 'following'
                ? 'Follow a few producers and their posts will appear here, newest first.'
                : 'Discover only shows posts from the last 30 days that it can explain.'
            }
            action={
              <Link
                href={tab === 'following' ? '/feed?tab=discover' : '/beats'}
                className="inline-flex h-10 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
              >
                {tab === 'following' ? 'Try discover' : 'Browse beats'}
              </Link>
            }
          />
        </div>
      ) : (
        <ul className="flex flex-col gap-4">
          {cards.map((card) => (
            <li key={card.id}>
              <PostCard post={card} queue={queue} signedIn={Boolean(actor)} />
            </li>
          ))}
        </ul>
      )}

      {tab === 'following' && nextCursor ? (
        <nav className="mt-6 flex justify-center" aria-label="Pagination">
          <Link
            href={`/feed?cursor=${encodeURIComponent(nextCursor)}`}
            className="rounded-[var(--radius-control)] border px-4 py-2 text-sm"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          >
            Older posts
          </Link>
        </nav>
      ) : null}
        </div>

        <FeedRail
          tags={railTags}
          producers={railProducers.map((producer) => ({
            handle: producer.handle,
            displayName: producer.displayName,
            followerCount: producer.followerCount,
            city: producer.profile?.city ?? null,
          }))}
        />
      </div>
    </main>
    </PointerGlow>
  )
}

function TabLink({
  href,
  active,
  children,
}: {
  href: string
  active: boolean
  children: React.ReactNode
}) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className="rounded-full border px-4 py-1.5 text-sm font-medium"
      style={{
        borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
        backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
        color: active ? 'var(--accent)' : 'var(--text-secondary)',
      }}
    >
      {children}
    </Link>
  )
}
