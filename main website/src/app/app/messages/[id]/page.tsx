import Link from 'next/link'
import { ArrowLeft, LogIn, ShieldOff } from 'lucide-react'
import { getCurrentUser } from '@/lib/auth'
import { resolveAssetUrls } from '@/lib/asset-url'
import { db } from '@/lib/db'
import { formatRelativeTime } from '@/lib/cn'
import { isAppError } from '@/lib/errors'
import { isCurrency } from '@/lib/money'
import {
  listMessages,
  requireParticipation,
  type ConversationAccess,
} from '@/server/services/conversation-service'
import { listOffersForConversation, parseMilestonePlan } from '@/server/services/offer-service'
import { Avatar, Badge, EmptyState } from '@/components/ui'
import { MessageComposer } from '@/components/messages/message-composer'
import { OfferCard, type OfferCardData } from '@/components/messages/offer-card'

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ id: string }>
}

const STAMP = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
})

/**
 * One conversation.
 *
 * Access is the service's decision: `requireParticipation` and `listMessages`
 * both carry the membership predicate, and a non-member gets the same refusal
 * as someone using an id that never existed. Nothing here re-reads the
 * conversation to "check" anything afterwards.
 */
export default async function ThreadPage({ params }: PageProps) {
  const { id } = await params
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
            title="Sign in to read this conversation"
            description="Threads are private to their participants."
            action={
              <Link
                href="/signin"
                className="inline-flex h-10 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
              >
                Sign in
              </Link>
            }
          />
        </div>
      </main>
    )
  }

  let access: ConversationAccess
  try {
    access = await requireParticipation(actor, id)
  } catch (error) {
    if (!isAppError(error)) throw error
    return <Refusal message={error.message} />
  }

  const [page, offers, members, membership] = await Promise.all([
    listMessages(actor, id, { limit: 50 }),
    listOffersForConversation(actor, id),
    db.user.findMany({
      where: { id: { in: access.memberIds } },
      select: {
        id: true,
        handle: true,
        displayName: true,
        profile: { select: { avatarAssetId: true } },
      },
    }),
    // The viewer's own membership row — their unread cursor, nobody else's.
    db.conversationMember.findFirst({
      where: { conversationId: id, userId: actor.id },
      select: { unreadCount: true },
    }),
  ])

  const urls = await resolveAssetUrls([
    ...members.map((member) => member.profile?.avatarAssetId),
    ...page.items.flatMap((message) => message.attachments.map((file) => file.assetId)),
  ])

  const memberById = new Map(members.map((member) => [member.id, member]))
  const others = members.filter((member) => member.id !== actor.id)
  const offerById = new Map(offers.map((offer) => [offer.id, offer]))
  const now = new Date()

  // Oldest first for reading; the service returns newest first for paging.
  const messages = [...page.items].reverse()

  return (
    <section className="flex min-h-[60vh] flex-col md:h-[calc(100vh-12rem)]">
      <header
        className="flex items-center gap-3 border-b px-4 py-3"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <Link
          href="/app/messages"
          className="shrink-0 md:hidden"
          aria-label="Back to conversations"
          style={{ color: 'var(--text-secondary)' }}
        >
          <ArrowLeft aria-hidden="true" className="size-5" />
        </Link>
        <Avatar
          name={others[0]?.displayName ?? 'Conversation'}
          src={others[0]?.profile?.avatarAssetId ? (urls.get(others[0].profile.avatarAssetId) ?? null) : null}
          size="md"
        />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            {others.map((member) => member.displayName).join(', ') || 'Conversation'}
          </h1>
          <p className="truncate text-xs" style={{ color: 'var(--text-muted)' }}>
            {others.map((member) => `@${member.handle}`).join(' · ')}
          </p>
        </div>
        {access.kind !== 'DIRECT' ? (
          <Badge label={access.kind === 'PROJECT' ? 'Project' : 'Support'} tone="neutral" size="sm" />
        ) : null}
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        {messages.length === 0 ? (
          <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
            No messages in this thread yet.
          </p>
        ) : null}

        {messages.map((message) => {
          const sender = memberById.get(message.senderId)
          const mine = message.senderId === actor.id
          const offer = message.offerId ? offerById.get(message.offerId) : undefined

          if (offer) {
            const view: OfferCardData = {
              id: offer.id,
              title: offer.title,
              description: offer.description,
              priceMinor: offer.priceMinor,
              currency: isCurrency(offer.currency) ? offer.currency : 'EUR',
              deliveryDays: offer.deliveryDays,
              revisions: offer.revisions,
              milestonePlan: parseMilestonePlan(offer.milestonePlan),
              licensingRequirements: offer.licensingRequirements,
              status: offer.status,
              expiresLabel: `${STAMP.format(offer.expiresAt)} UTC`,
              expired: offer.expiresAt <= now,
              viewerIsRecipient: offer.recipientId === actor.id,
              viewerIsSender: offer.senderId === actor.id,
              senderName: memberById.get(offer.senderId)?.displayName ?? 'a member',
            }
            return (
              <div key={message.id} className="max-w-full">
                <OfferCard offer={view} />
                <p className="mt-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  <time dateTime={message.createdAt.toISOString()}>
                    {formatRelativeTime(message.createdAt)}
                  </time>
                </p>
              </div>
            )
          }

          if (message.kind === 'SYSTEM') {
            return (
              <p
                key={message.id}
                className="mx-auto max-w-prose rounded-full px-3 py-1 text-center text-xs"
                style={{ backgroundColor: 'var(--surface-inset)', color: 'var(--text-muted)' }}
              >
                {message.body}
              </p>
            )
          }

          return (
            <article
              key={message.id}
              className={`flex max-w-[85%] flex-col gap-1 ${mine ? 'self-end items-end' : 'self-start'}`}
            >
              <div
                className="rounded-[var(--radius-card)] px-3 py-2"
                style={{
                  backgroundColor: mine ? 'var(--accent-soft)' : 'var(--surface-inset)',
                  color: 'var(--text-primary)',
                }}
              >
                {!mine ? (
                  <p className="text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                    {sender?.displayName ?? 'Member'}
                  </p>
                ) : null}
                {message.body ? (
                  <p className="text-sm break-words whitespace-pre-wrap">{message.body}</p>
                ) : null}
                {message.attachments.length > 0 ? (
                  <ul className="mt-2 flex flex-col gap-1">
                    {message.attachments.map((file) => {
                      const url = urls.get(file.assetId)
                      return (
                        <li key={file.id} className="text-xs">
                          {url ? (
                            <a href={url} className="underline" style={{ color: 'var(--accent)' }}>
                              Attachment
                            </a>
                          ) : (
                            <span style={{ color: 'var(--text-muted)' }}>
                              Attachment (private — open from the project files)
                            </span>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                ) : null}
              </div>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                <time dateTime={message.createdAt.toISOString()} title={message.createdAt.toISOString()}>
                  {formatRelativeTime(message.createdAt)}
                </time>
                {message.editedAt ? ' · edited' : ''}
              </p>
            </article>
          )
        })}
      </div>

      <MessageComposer conversationId={id} unreadCount={membership?.unreadCount ?? 0} />
    </section>
  )
}

function Refusal({ message }: { message: string }) {
  return (
    <section className="p-4">
      <EmptyState
        icon={<ShieldOff aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />}
        title="This conversation is not available"
        description={`${message} Threads are visible only to the people in them.`}
        action={
          <Link
            href="/app/messages"
            className="inline-flex h-10 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
          >
            Back to messages
          </Link>
        }
      />
    </section>
  )
}
