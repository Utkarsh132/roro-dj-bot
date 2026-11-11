import Link from 'next/link'
import type { Metadata } from 'next'
import { getCurrentUser } from '@/lib/auth'
import { getDictionary } from '@/lib/i18n/server'
import { EmptyState } from '@/components/ui'
import { EventForm } from '@/components/events/event-form'

export const metadata: Metadata = {
  title: 'Post an event',
  description: 'Put a club night, gig, open-decks session or showcase on the RORO listing.',
  alternates: { canonical: '/events/new' },
  // A form is never a search result worth having.
  robots: { index: false, follow: false },
}

export const dynamic = 'force-dynamic'

export default async function NewEventPage() {
  // `getCurrentUser()`, not `requireUser()`. requireUser throws
  // `unauthenticated()`, which on a page renders as an error rather than as a
  // sign-in prompt — so anyone opening this URL while signed out got a crash
  // page instead of being told to sign in. Every other gated page in this app
  // reads the user and renders a refusal; this now matches them.
  const user = await getCurrentUser()
  const t = await getDictionary()

  if (!user) {
    return (
      <main id="main" className="shell py-8 sm:py-12">
        <div className="page-card">
          <EmptyState
            title={t.events.signInTitle}
            description={t.events.signInBody}
          />
          <div className="mt-4 flex gap-3">
            <Link
              href="/signin?next=/events/new"
              className="rounded-[var(--radius-pill)] px-5 py-2.5 text-sm font-semibold"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
            >
              {t.events.signIn}
            </Link>
            <Link
              href="/events"
              className="rounded-[var(--radius-pill)] border px-5 py-2.5 text-sm font-semibold"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
            >
              {t.events.back}
            </Link>
          </div>
        </div>
      </main>
    )
  }

  return (
    <main id="main" className="shell py-8 sm:py-12">
      <div className="page-card">
        <h1 className="display-lg" style={{ color: 'var(--text-primary)' }}>
          {t.events.newTitle}
        </h1>
        <p className="mt-2 max-w-[62ch] text-sm" style={{ color: 'var(--text-secondary)' }}>
          {t.events.newBlurb}
        </p>
        <p className="mt-3 max-w-[62ch] text-xs" style={{ color: 'var(--text-muted)' }}>
          {t.events.newRules}
        </p>

        <EventForm t={t.events} />
      </div>
    </main>
  )
}
