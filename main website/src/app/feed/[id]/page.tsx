import Link from 'next/link'
import { ArrowLeft, EyeOff } from 'lucide-react'
import { getCurrentUser } from '@/lib/auth'
import { isAppError } from '@/lib/errors'
import { getPost, type FeedPost } from '@/server/services/feed-service'
import { EmptyState } from '@/components/ui'
import { PostCard } from '@/components/feed/post-card'
import { buildPostCards, playableQueue } from '@/components/feed/post-data'

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ id: string }>
}

/**
 * A single post, with its whole comment thread open.
 *
 * This is what the feed's share control copies. The service decides whether the
 * viewer may see the post at all — a followers-only post gives a stranger the
 * same answer as a post that never existed, which is the point.
 *
 * The refusal is rendered in place rather than through `notFound()`: the feed
 * segment has a `loading.tsx`, so the shell is already streaming by the time
 * the service answers and a 404 status could no longer be set honestly. A
 * clear, correct page beats a 200 response wearing a 404's clothes.
 */
export default async function PostPage({ params }: PageProps) {
  const { id } = await params
  const actor = await getCurrentUser()

  let post: FeedPost
  try {
    post = await getPost(actor, id)
  } catch (error) {
    if (!isAppError(error)) throw error
    return (
      <main id="main" className="shell-read py-8">
        <div
          className="rounded-[var(--radius-card)] border"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
        >
          <EmptyState
            icon={<EyeOff aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />}
            title="This post is not available"
            description={`${error.message} It may have been deleted, or its author limits who can see it.`}
            action={
              <Link
                href="/feed"
                className="inline-flex h-10 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
              >
                Back to feed
              </Link>
            }
          />
        </div>
      </main>
    )
  }

  const cards = await buildPostCards(actor, [post])
  const card = cards[0]
  if (!card) throw new Error('A visible post produced no card.')

  return (
    <main id="main" className="shell-read py-8">
      <Link
        href="/feed"
        className="mb-4 inline-flex items-center gap-1.5 text-sm"
        style={{ color: 'var(--text-secondary)' }}
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        Back to feed
      </Link>

      <PostCard
        post={card}
        queue={playableQueue(cards)}
        signedIn={Boolean(actor)}
        defaultCommentsOpen
      />
    </main>
  )
}
