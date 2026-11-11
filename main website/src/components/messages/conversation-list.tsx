'use client'

import Link from 'next/link'
import { useState } from 'react'
import { usePathname } from 'next/navigation'
import { BellOff } from 'lucide-react'
import { cn } from '@/lib/cn'
import { Avatar, Badge } from '@/components/ui'

/**
 * The thread rail.
 *
 * Mobile shows one pane at a time: the list at `/app/messages`, the thread once
 * one is open. From `md` up both are visible, which is why the decision is made
 * from the pathname rather than by rendering the list twice.
 */

export interface ConversationListItem {
  id: string
  title: string
  /** Sender-prefixed preview of the last message, or a kind label. */
  preview: string
  /** Pre-formatted on the server so the markup does not depend on the clock. */
  timeLabel: string
  unreadCount: number
  avatarUrl: string | null
  kindLabel: string | null
  isMuted: boolean
}

export function ConversationList({
  items,
  requests = [],
  labels,
}: {
  items: ConversationListItem[]
  /** Threads from people a private account has not accepted. */
  requests?: ConversationListItem[]
  /** Client component, so the copy arrives as a prop rather than from getDictionary. */
  labels: { inbox: string; requests: string; requestsNote: string }
}) {
  const pathname = usePathname()
  const threadOpen = pathname !== '/app/messages'
  const [tray, setTray] = useState<'inbox' | 'requests'>('inbox')

  const shown = tray === 'requests' ? requests : items

  return (
    <nav
      aria-label="Conversations"
      className={cn(
        'min-w-0 md:block md:border-r',
        threadOpen ? 'hidden' : 'block',
      )}
      style={{ borderColor: 'var(--border-subtle)' }}
    >
      {/* The tray switch only appears once there is something in it. A tab
          labelled "Requests (0)" on every inbox is a permanent reminder of a
          feature most people will never use. */}
      {requests.length > 0 && (
        <div
          className="flex border-b"
          style={{ borderColor: 'var(--border-subtle)' }}
          role="tablist"
        >
          {(['inbox', 'requests'] as const).map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={tray === value}
              onClick={() => setTray(value)}
              className="flex-1 px-4 py-2.5 text-sm font-semibold"
              style={{
                color: tray === value ? 'var(--accent)' : 'var(--text-secondary)',
                borderBottom:
                  tray === value ? '2px solid var(--accent)' : '2px solid transparent',
              }}
            >
              {value === 'inbox' ? labels.inbox : `${labels.requests} (${requests.length})`}
            </button>
          ))}
        </div>
      )}

      {tray === 'requests' && (
        <p className="px-4 py-3 text-xs" style={{ color: 'var(--text-muted)' }}>
          {labels.requestsNote}
        </p>
      )}

      <ul className="flex flex-col">
        {shown.map((item) => {
          const active = pathname === `/app/messages/${item.id}`
          return (
            <li key={item.id}>
              <Link
                href={`/app/messages/${item.id}`}
                aria-current={active ? 'page' : undefined}
                className="flex items-start gap-3 border-b px-4 py-3 transition-colors"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: active ? 'var(--surface-inset)' : 'transparent',
                }}
              >
                <Avatar name={item.title} src={item.avatarUrl} size="md" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span
                      className="truncate text-sm font-semibold"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {item.title}
                    </span>
                    <span className="shrink-0 text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                      {item.timeLabel}
                    </span>
                  </span>
                  <span className="mt-0.5 flex items-center gap-1.5">
                    <span
                      className="min-w-0 flex-1 truncate text-xs"
                      style={{
                        color: item.unreadCount > 0 ? 'var(--text-primary)' : 'var(--text-muted)',
                        fontWeight: item.unreadCount > 0 ? 600 : 400,
                      }}
                    >
                      {item.preview}
                    </span>
                    {item.isMuted ? (
                      <BellOff aria-label="Muted" className="size-3 shrink-0" style={{ color: 'var(--text-muted)' }} />
                    ) : null}
                    {item.unreadCount > 0 ? (
                      <span
                        className="inline-flex min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums"
                        style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
                      >
                        {item.unreadCount}
                        <span className="visually-hidden"> unread messages</span>
                      </span>
                    ) : null}
                  </span>
                  {item.kindLabel ? (
                    <span className="mt-1 inline-flex">
                      <Badge label={item.kindLabel} tone="neutral" size="sm" decorative />
                    </span>
                  ) : null}
                </span>
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
