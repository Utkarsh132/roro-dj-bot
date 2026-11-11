import Link from 'next/link'
import { getCurrentUser } from '@/lib/auth'
import { canReviewFeedback, listFeedback } from '@/server/services/feedback-service'
import { FeedbackInbox } from '@/components/feedback/feedback-inbox'
export const dynamic = 'force-dynamic'
export default async function FeedbackInboxPage() {
  const actor = await getCurrentUser()
  if (!actor || !canReviewFeedback(actor)) return <main id="main" className="mx-auto max-w-3xl px-4 py-10"><h1 className="feed-title shout">Private feedback inbox</h1><p className="mt-4">This inbox is restricted to authorised RORO reviewers.</p><Link className="mt-4 inline-block underline" href="/feedback">Send feedback</Link></main>
  const page = await listFeedback(actor,{})
  return <main id="main" className="mx-auto max-w-4xl px-4 py-10 sm:px-6"><h1 className="feed-title shout">Feedback inbox</h1><p className="mt-4 text-sm">Private bug reports, feature ideas and new-page suggestions.</p><FeedbackInbox initial={{ ...page, feedback:page.feedback.map(item=>({ ...item, createdAt:item.createdAt.toISOString() })) }} /></main>
}
