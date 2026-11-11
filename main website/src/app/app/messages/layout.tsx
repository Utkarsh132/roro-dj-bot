import { getCurrentUser } from '@/lib/auth'
import { resolveAssetUrls } from '@/lib/asset-url'
import { db } from '@/lib/db'
import { getDictionary } from '@/lib/i18n/server'
import { formatRelativeTime } from '@/lib/cn'
import { listConversations } from '@/server/services/conversation-service'
import {
  ConversationList,
  type ConversationListItem,
} from '@/components/messages/conversation-list'

/**
 * Messages shell: the thread rail plus whichever thread is open.
 *
 * The rail is fetched once here rather than by each thread page, so switching
 * threads does not refetch the list. `listConversations` paginates the viewer's
 * own membership rows, so the rail is scoped to them by construction — there is
 * no "conversations where I am a member" filter for anyone to forget.
 *
 * A signed-out visitor gets no shell at all; the page below renders the
 * sign-in prompt and owns its own <main>.
 */
export default async function MessagesLayout({ children }: { children: React.ReactNode }) {
  const t = await getDictionary()
  const actor = await getCurrentUser()
  if (!actor) return <>{children}</>

  // Both trays in one pass. The requests count is needed for the tab badge
  // whichever tray is being shown, and a second round trip for a number is not
  // worth saving forty rows we already know how to fetch.
  const [page, requestPage] = await Promise.all([
    listConversations(actor, { limit: 40 }),
    listConversations(actor, { limit: 40, tray: 'requests' }),
  ])

  const participantIds = [
    ...new Set(
      [...page.items, ...requestPage.items].flatMap((item) =>
        item.participants.map((person) => person.id),
      ),
    ),
  ]
  const profiles = participantIds.length
    ? await db.profile.findMany({
        where: { userId: { in: participantIds } },
        select: { userId: true, avatarAssetId: true },
      })
    : []
  const urls = await resolveAssetUrls(profiles.map((profile) => profile.avatarAssetId))
  const avatarByUser = new Map(
    profiles.map((profile) => [
      profile.userId,
      profile.avatarAssetId ? (urls.get(profile.avatarAssetId) ?? null) : null,
    ]),
  )

  const toItem = (conversation: (typeof page.items)[number]): ConversationListItem => {
    const names = conversation.participants.map((person) => person.displayName)
    const last = conversation.lastMessage
    const mine = last?.senderId === actor.id

    const preview = !last
      ? 'No messages yet'
      : last.kind === 'OFFER'
        ? `${mine ? 'You sent' : 'Sent'} a custom offer`
        : last.kind === 'ATTACHMENT'
          ? `${mine ? 'You sent' : 'Sent'} an attachment`
          : `${mine ? 'You: ' : ''}${last.body ?? ''}`

    return {
      id: conversation.id,
      title: conversation.subject ?? (names.length > 0 ? names.join(', ') : 'Conversation'),
      preview,
      timeLabel: conversation.lastMessageAt ? formatRelativeTime(conversation.lastMessageAt) : '',
      unreadCount: conversation.unreadCount,
      avatarUrl: conversation.participants[0]
        ? (avatarByUser.get(conversation.participants[0].id) ?? null)
        : null,
      kindLabel:
        conversation.kind === 'PROJECT'
          ? 'Project'
          : conversation.kind === 'SUPPORT'
            ? 'Support'
            : null,
      isMuted: conversation.isMuted,
    }
  }

  const items = page.items.map(toItem)
  const requestItems = requestPage.items.map(toItem)

  return (
    <main id="main" className="shell-mid px-0 sm:px-6 sm:py-8">
      <div
        // A minimum height, or an empty inbox collapses to a thin strip and
        // the footer rides up to fill the screen — which reads as a broken
        // page rather than an empty one.
        className="grid min-h-[70vh] min-w-0 overflow-hidden sm:rounded-[var(--radius-card)] sm:border md:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
      >
        <ConversationList
          items={items}
          requests={requestItems}
          labels={{
            inbox: t.social.inbox,
            requests: t.social.requests,
            requestsNote: t.social.requestsNote,
          }}
        />
        <div className="min-w-0">{children}</div>
      </div>
    </main>
  )
}
