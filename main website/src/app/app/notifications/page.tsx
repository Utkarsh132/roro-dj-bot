import Link from 'next/link'
import type { Metadata } from 'next'
import { Bell, LogIn } from 'lucide-react'
import type { NotificationGroup } from '@/generated/prisma'
import { getCurrentUser } from '@/lib/auth'
import { formatRelativeTime } from '@/lib/cn'
import { getUnreadCounts, listNotifications } from '@/server/services/notification-service'
import { listConnections } from '@/server/services/network-service'
import { resolveAssetUrls } from '@/lib/asset-url'
import { ConnectionActions } from '@/components/profile/connection-actions'
import { Badge, EmptyState } from '@/components/ui'
import { MarkAllReadButton, MarkReadButton, MarkReadOnView } from './notification-actions'

export const metadata: Metadata = {
  title: 'Notifications',
  description: 'Everything RORO needs to tell you, grouped by what it is about.',
}

export const dynamic = 'force-dynamic'

const GROUPS = [
  'SOCIAL',
  'MESSAGES',
  'PROJECTS',
  'PAYMENTS',
  'RIGHTS',
  'PLATFORM',
  'SUPPORT',
] as const satisfies readonly NotificationGroup[]

const GROUP_LABEL: Record<NotificationGroup, string> = {
  SOCIAL: 'Social',
  MESSAGES: 'Messages',
  PROJECTS: 'Projects',
  PAYMENTS: 'Payments',
  RIGHTS: 'Rights',
  PLATFORM: 'Platform',
  SUPPORT: 'Support',
}

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function isGroup(value: string | undefined): value is NotificationGroup {
  return GROUPS.includes(value as NotificationGroup)
}

export default async function NotificationsPage({ searchParams }: PageProps) {
  const params = await searchParams
  const actor = await getCurrentUser()

  if (!actor) {
    return (
      <Shell>
        <div
          className="rounded-[var(--radius-card)] border"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
        >
          <EmptyState
            icon={<LogIn aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />}
            title="Sign in to see your notifications"
            description="Follows, messages, project events, payouts and rights records are all notified to your account."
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
      </Shell>
    )
  }

  const groupParam = first(params.group)?.toUpperCase()
  const group = isGroup(groupParam) ? groupParam : undefined
  const unreadOnly = first(params.unread) === '1'

  // Counts come from a groupBy over the actor's unread rows — never a cached or
  // estimated badge number.
  const [counts, pendingRequests, page] = await Promise.all([
    getUnreadCounts(actor),
    listConnections(actor, { status: 'PENDING', direction: 'INCOMING', limit: 10 }),
    listNotifications(actor, {
      ...(group ? { group } : {}),
      ...(unreadOnly ? { unreadOnly: true } : {}),
      limit: 50,
      ...(first(params.cursor) ? { cursor: first(params.cursor) } : {}),
    }),
  ])

  // Grouped for display even when every group is being shown, so the page reads
  // as "what is this about" rather than one undifferentiated stream.
  const byGroup = new Map<NotificationGroup, typeof page.items>()
  for (const item of page.items) {
    const bucket = byGroup.get(item.group) ?? []
    bucket.push(item)
    byGroup.set(item.group, bucket)
  }

  const visibleGroups = GROUPS.filter((value) => (byGroup.get(value)?.length ?? 0) > 0)

  const requestAvatars = await resolveAssetUrls(
    pendingRequests.items.map((entry) => entry.person.profile?.avatarAssetId),
  )

  return (
    <Shell>
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl" style={{ color: 'var(--text-primary)' }}>
            Notifications
          </h1>
          <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
            {counts.total === 0
              ? 'Everything here has been read.'
              : `${counts.total} unread across ${
                  GROUPS.filter((value) => counts.byGroup[value] > 0).length
                } group${GROUPS.filter((value) => counts.byGroup[value] > 0).length === 1 ? '' : 's'}.`}
          </p>
        </div>
        <MarkAllReadButton
          {...(group ? { group } : {})}
          count={group ? counts.byGroup[group] : counts.total}
        />
      </header>

      {/* Clears the bell once the page has been seen. The explicit buttons
          above and on each row stay — this only removes the need to press one
          just to stop a badge lying about what you have read. */}
      <MarkReadOnView unreadCount={counts.total} />

      {/* Connection requests sit above everything else and carry their own
          buttons. A request buried in a list of read notifications is a
          decision somebody never gets around to making. */}
      {pendingRequests.items.length > 0 ? (
        <section
          className="mb-5 rounded-[var(--radius-card)] border p-4"
          style={{
            borderColor: 'color-mix(in oklab, var(--accent) 45%, var(--border-subtle))',
            backgroundColor: 'var(--surface-raised)',
          }}
        >
          <h2 className="mb-3 text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            Connection requests ({pendingRequests.items.length})
          </h2>
          <ul className="flex flex-col gap-2">
            {pendingRequests.items.map((entry) => {
              const avatarId = entry.person.profile?.avatarAssetId ?? null
              const avatar = avatarId ? requestAvatars.get(avatarId) : null
              return (
                <li key={entry.connectionId} className="flex items-center gap-3">
                  <Link
                    href={`/u/${entry.person.handle}`}
                    className="size-10 shrink-0 overflow-hidden rounded-full"
                    style={{ backgroundColor: 'var(--surface-inset)' }}
                  >
                    {avatar ? (
                      // eslint-disable-next-line @next/next/no-img-element -- generated demo avatars are already sized
                      <img src={avatar} alt="" className="size-full object-cover" />
                    ) : null}
                  </Link>
                  <div className="min-w-0 flex-1">
                    <Link
                      href={`/u/${entry.person.handle}`}
                      className="block truncate text-sm font-medium hover:underline"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {entry.person.displayName}
                    </Link>
                    <span className="block truncate text-xs" style={{ color: 'var(--text-muted)' }}>
                      wants to connect
                    </span>
                  </div>
                  <ConnectionActions connectionId={entry.connectionId} mode="respond" />
                </li>
              )
            })}
          </ul>
          <Link
            href="/app/connections"
            className="mt-3 inline-block text-xs hover:underline"
            style={{ color: 'var(--accent)' }}
          >
            See all connections
          </Link>
        </section>
      ) : null}

      <div className="scroll-x mb-3 flex gap-2 pb-1">
        <GroupChip href="/app/notifications" active={!group} label="All" count={counts.total} />
        {GROUPS.map((value) => (
          <GroupChip
            key={value}
            href={`/app/notifications?group=${value.toLowerCase()}`}
            active={group === value}
            label={GROUP_LABEL[value]}
            count={counts.byGroup[value]}
          />
        ))}
      </div>

      <div className="mb-5">
        <Link
          href={
            unreadOnly
              ? group
                ? `/app/notifications?group=${group.toLowerCase()}`
                : '/app/notifications'
              : group
                ? `/app/notifications?group=${group.toLowerCase()}&unread=1`
                : '/app/notifications?unread=1'
          }
          className="text-xs underline"
          style={{ color: 'var(--accent)' }}
        >
          {unreadOnly ? 'Show read notifications too' : 'Show unread only'}
        </Link>
      </div>

      {page.items.length === 0 ? (
        <div
          className="rounded-[var(--radius-card)] border"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
        >
          <EmptyState
            icon={<Bell aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />}
            title="Nothing here"
            description={
              unreadOnly
                ? 'No unread notifications in this view.'
                : 'Notifications appear as people follow you, message you and move your projects along.'
            }
          />
        </div>
      ) : (
        <div className="flex flex-col gap-6">
          {visibleGroups.map((value) => (
            <section key={value}>
              <h2
                className="mb-2 flex items-center gap-2 text-[11px] font-semibold tracking-wide uppercase"
                style={{ color: 'var(--text-muted)' }}
              >
                {GROUP_LABEL[value]}
                {counts.byGroup[value] > 0 ? (
                  <Badge label={`${counts.byGroup[value]} unread`} tone="accent" size="sm" />
                ) : null}
              </h2>
              <ul
                className="overflow-hidden rounded-[var(--radius-card)] border"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
              >
                {(byGroup.get(value) ?? []).map((item) => (
                  <li
                    key={item.id}
                    className="flex items-start gap-3 border-b px-4 py-3 last:border-b-0"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      backgroundColor: item.readAt ? 'transparent' : 'var(--accent-soft)',
                    }}
                  >
                    <span
                      aria-hidden="true"
                      className="mt-1.5 size-2 shrink-0 rounded-full"
                      style={{ backgroundColor: item.readAt ? 'transparent' : 'var(--accent)' }}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {item.linkUrl ? (
                          <Link href={item.linkUrl} className="hover:underline">
                            {item.title}
                          </Link>
                        ) : (
                          item.title
                        )}
                      </p>
                      {item.body ? (
                        <p className="mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                          {item.body}
                        </p>
                      ) : null}
                      <p className="mt-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        <time dateTime={item.createdAt.toISOString()}>
                          {formatRelativeTime(item.createdAt)}
                        </time>
                        {item.readAt ? ' · read' : ''}
                      </p>
                    </div>
                    {item.readAt ? null : <MarkReadButton notificationId={item.id} />}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      {page.nextCursor ? (
        <nav className="mt-6 flex justify-center" aria-label="Pagination">
          <Link
            href={`/app/notifications?${new URLSearchParams({
              ...(group ? { group: group.toLowerCase() } : {}),
              ...(unreadOnly ? { unread: '1' } : {}),
              cursor: page.nextCursor,
            }).toString()}`}
            className="rounded-[var(--radius-control)] border px-4 py-2 text-sm"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          >
            Older notifications
          </Link>
        </nav>
      ) : null}
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main id="main" className="shell-read py-8">
      {children}
    </main>
  )
}

function GroupChip({
  href,
  active,
  label,
  count,
}: {
  href: string
  active: boolean
  label: string
  count: number
}) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium whitespace-nowrap"
      style={{
        borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
        backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
        color: active ? 'var(--accent)' : 'var(--text-secondary)',
      }}
    >
      {label}
      {count > 0 ? (
        <span
          className="inline-flex min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold tabular-nums"
          style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
        >
          {count}
        </span>
      ) : null}
    </Link>
  )
}
