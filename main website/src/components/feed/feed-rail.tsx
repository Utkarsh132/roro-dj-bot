import Link from 'next/link'
import { Hash, TrendingUp, Users } from 'lucide-react'

/**
 * The feed's right-hand rail.
 *
 * Exists because the feed page is now full width: a single 700px column on a
 * 2560px screen is mostly empty space. The rail fills it with something worth
 * reading rather than padding.
 *
 * Everything here is real data queried on the server — tags that actually have
 * posts, producers who actually have followers. Nothing is invented to fill the
 * column, and when there is nothing to show the section is omitted rather than
 * rendered empty.
 *
 * Hidden below xl, where the single column already fills the screen.
 */

export interface RailTag {
  tag: string
  label: string | null
  postCount: number
}

export interface RailProducer {
  handle: string
  displayName: string
  followerCount: number
  city: string | null
}

export function FeedRail({
  tags,
  producers,
}: {
  tags: RailTag[]
  producers: RailProducer[]
}) {
  if (tags.length === 0 && producers.length === 0) return null

  return (
    // Sticky so the rail stays with you down a long feed. The offset clears the
    // sticky header; the max-height and scroll keep a tall rail from being
    // unreachable on a short viewport.
    <aside
      className="hidden xl:block"
      aria-label="Around the feed"
    >
      <div className="sticky top-24 flex max-h-[calc(100vh-8rem)] flex-col gap-4 overflow-y-auto pb-4">
        {tags.length > 0 ? (
          <RailPanel title="Trending tags" icon={<TrendingUp className="size-3.5" />}>
            <ul className="flex flex-wrap gap-1.5">
              {tags.slice(0, 12).map((tag) => (
                <li key={tag.tag}>
                  <Link
                    href={`/tags/${encodeURIComponent(tag.tag)}`}
                    className="inline-flex items-center gap-1 rounded-[var(--radius-pill)] border px-2.5 py-1 text-xs font-medium transition-colors hover:border-[var(--accent)]"
                    style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                  >
                    <Hash className="size-3" style={{ color: 'var(--accent)' }} aria-hidden />
                    {tag.label ?? tag.tag}
                    <span style={{ color: 'var(--text-muted)' }}>{tag.postCount}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </RailPanel>
        ) : null}

        {producers.length > 0 ? (
          <RailPanel title="Producers to know" icon={<Users className="size-3.5" />}>
            <ul className="flex flex-col gap-2.5">
              {producers.slice(0, 6).map((producer) => (
                <li key={producer.handle}>
                  <Link href={`/u/${producer.handle}`} className="group flex items-center gap-2.5">
                    {/* Initial-only avatar: the rail has no asset URLs resolved,
                        and a broken <img> reads worse than a clean monogram. */}
                    <span
                      className="grid size-8 shrink-0 place-items-center rounded-full text-xs font-bold"
                      style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                      aria-hidden
                    >
                      {producer.displayName.slice(0, 1).toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span
                        className="block truncate text-sm font-medium group-hover:underline"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {producer.displayName}
                      </span>
                      <span className="block truncate text-xs" style={{ color: 'var(--text-muted)' }}>
                        {producer.city ? `${producer.city} · ` : ''}
                        {producer.followerCount} follower{producer.followerCount === 1 ? '' : 's'}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </RailPanel>
        ) : null}
      </div>
    </aside>
  )
}

function RailPanel({
  title,
  icon,
  children,
}: {
  title: string
  icon: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section
      className="rounded-[var(--radius-card)] border p-4"
      style={{
        borderColor: 'var(--border-subtle)',
        backgroundColor: 'color-mix(in oklab, var(--surface-raised) 82%, transparent)',
      }}
    >
      <h2
        className="mb-3 flex items-center gap-1.5 font-mono text-[10px] tracking-[0.2em] uppercase"
        style={{ color: 'var(--text-muted)' }}
      >
        <span style={{ color: 'var(--accent)' }}>{icon}</span>
        {title}
      </h2>
      {children}
    </section>
  )
}
