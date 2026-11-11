import Link from 'next/link'
import { notFound } from 'next/navigation'
import type { Metadata } from 'next'
import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { resolveAssetUrls } from '@/lib/asset-url'
import { postVisibilityWhere } from '@/server/services/feed-service'
import { RichBody } from '@/components/feed/rich-body'
import { formatRelativeTime } from '@/lib/cn'

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ tag: string }>
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { tag } = await params
  return { title: `#${decodeURIComponent(tag)}` }
}

export default async function TagPage({ params }: PageProps) {
  const { tag: raw } = await params
  const tag = decodeURIComponent(raw).toLowerCase().replace(/^#/, '')
  const actor = await getCurrentUser()

  const hashtag = await db.hashtag.findUnique({
    where: { tag },
    select: { tag: true, label: true, postCount: true },
  })
  if (!hashtag) notFound()

  // Visibility is the same database predicate the feed uses, so a tag page can
  // never surface a followers-only post to someone who does not follow.
  const posts = await db.post.findMany({
    where: {
      AND: [postVisibilityWhere(actor?.id ?? null), { hashtags: { some: { hashtag: { tag } } } }],
    },
    orderBy: { createdAt: 'desc' },
    take: 40,
    select: {
      id: true,
      body: true,
      createdAt: true,
      likeCount: true,
      commentCount: true,
      author: {
        select: {
          handle: true,
          displayName: true,
          profile: { select: { avatarAssetId: true } },
        },
      },
    },
  })

  const avatarUrls = await resolveAssetUrls(posts.map((p) => p.author.profile?.avatarAssetId))

  const related = await db.hashtag.findMany({
    where: { tag: { not: tag }, postCount: { gt: 0 } },
    orderBy: { postCount: 'desc' },
    take: 10,
    select: { tag: true, label: true, postCount: true },
  })

  return (
    <main id="main" className="shell-read py-8">
      <h1 className="feed-title shout neon">#{hashtag.label}</h1>
      <p className="mt-2 mb-6 text-sm" style={{ color: 'var(--text-secondary)' }}>
        {hashtag.postCount} {hashtag.postCount === 1 ? 'post' : 'posts'}
      </p>

      {related.length > 0 ? (
        <div className="scroll-x mb-6 flex gap-2 pb-1">
          {related.map((other) => (
            <Link
              key={other.tag}
              href={`/tags/${encodeURIComponent(other.tag)}`}
              className="shrink-0 rounded-full border px-3 py-1.5 text-xs"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
            >
              #{other.label}
            </Link>
          ))}
        </div>
      ) : null}

      {posts.length === 0 ? (
        <p
          className="rounded-[var(--radius-card)] border p-8 text-center text-sm"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
        >
          Nothing here you are allowed to see. Tags respect who a post was for.
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {posts.map((post) => {
            const avatarId = post.author.profile?.avatarAssetId
            const avatar = avatarId ? avatarUrls.get(avatarId) : null
            return (
              <li
                key={post.id}
                className="edge-light reveal rounded-[var(--radius-card)] border p-4"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
              >
                <div className="mb-2 flex items-center gap-2">
                  <span
                    className="size-8 overflow-hidden rounded-full"
                    style={{ backgroundColor: 'var(--surface-inset)' }}
                  >
                    {avatar ? (
                      // eslint-disable-next-line @next/next/no-img-element -- generated demo avatars are already sized
                      <img src={avatar} alt="" className="duotone size-full object-cover" />
                    ) : null}
                  </span>
                  <Link
                    href={`/u/${post.author.handle}`}
                    className="text-sm font-medium hover:underline"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {post.author.displayName}
                  </Link>
                  <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    {formatRelativeTime(post.createdAt)}
                  </span>
                </div>

                <RichBody text={post.body} className="text-sm" />

                <Link
                  href={`/feed/${post.id}`}
                  className="mt-2 inline-block text-xs hover:underline"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {post.likeCount} likes · {post.commentCount} comments
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </main>
  )
}
