import type { Metadata } from 'next'
import Link from 'next/link'
import { FeedbackForm } from '@/components/feedback/feedback-form'
import { getCurrentUser } from '@/lib/auth'
import { canReviewFeedback } from '@/server/services/feedback-service'

export const metadata: Metadata = { title: 'Feedback & ideas', description: 'Report a bug or suggest a feature or new page for RORO.', alternates: { canonical: '/feedback' } }
export const dynamic = 'force-dynamic'
export default async function FeedbackPage() {
  const user = await getCurrentUser()
  return <main id="main" className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
    <h1 className="feed-title shout">Help shape RORO.</h1>
    <p className="mt-4 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>Something broken, an idea worth building, or a page you wish existed? Tell us what would help.</p>
    <p className="mt-2 text-sm leading-relaxed" style={{ color: 'var(--text-muted)' }}>Feedback goes privately to RORO for review. You can submit without signing in, including when you have trouble accessing your account.</p>
    {canReviewFeedback(user) && <Link className="mt-4 inline-block text-sm underline" href="/app/feedback">Open your feedback inbox</Link>}
    <FeedbackForm />
  </main>
}
