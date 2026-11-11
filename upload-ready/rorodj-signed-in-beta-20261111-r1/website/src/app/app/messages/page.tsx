import Link from 'next/link'
import type { Metadata } from 'next'
import { LogIn, MessagesSquare } from 'lucide-react'
import { getCurrentUser } from '@/lib/auth'
import { listConversations } from '@/server/services/conversation-service'
import { EmptyState } from '@/components/ui'

export const metadata: Metadata = {
  title: 'Messages',
  description: 'Your conversations, offers and project threads on RORO.',
}

export const dynamic = 'force-dynamic'

/**
 * The messages index.
 *
 * On mobile the rail in the layout is the whole screen here, so this pane only
 * needs to say what to do next; from `md` up it sits beside the rail.
 */
export default async function MessagesPage() {
  const actor = await getCurrentUser()

  if (!actor) {
    return (
      <main id="main" className="shell-read py-8">
        <div
          className="rounded-[var(--radius-card)] border"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
        >
          <EmptyState
            icon={<LogIn aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />}
            title="Sign in to read your messages"
            description="Conversations, custom offers and project threads all live on your account."
            action={
              <Link
                href="/signin"
                className="inline-flex h-10 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
              >
                Sign in
              </Link>
            }
            secondaryAction={
              <Link href="/services" className="text-sm underline" style={{ color: 'var(--accent)' }}>
                Browse services instead
              </Link>
            }
          />
        </div>
      </main>
    )
  }

  const page = await listConversations(actor, { limit: 1 })
  const hasThreads = page.items.length > 0

  return (
    <section className="hidden min-h-[60vh] items-center justify-center md:flex">
      <EmptyState
        icon={<MessagesSquare aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />}
        title={hasThreads ? 'Choose a conversation' : 'No conversations yet'}
        description={
          hasThreads
            ? 'Pick a thread on the left to read it and reply.'
            : 'Message a provider from their storefront and the thread will appear here.'
        }
        {...(hasThreads
          ? {}
          : {
              action: (
                <Link
                  href="/services"
                  className="inline-flex h-10 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
                  style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
                >
                  Browse services
                </Link>
              ),
            })}
      />
    </section>
  )
}
