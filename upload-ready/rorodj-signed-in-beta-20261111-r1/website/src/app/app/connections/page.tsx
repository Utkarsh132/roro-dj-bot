import Link from 'next/link'
import type { Metadata } from 'next'
import { getCurrentUser } from '@/lib/auth'
import { resolveAssetUrls } from '@/lib/asset-url'
import { listBlocked, listConnections } from '@/server/services/network-service'
import { ConnectionActions, UnblockButton } from '@/components/profile/connection-actions'

export const metadata: Metadata = { title: 'Connections' }
export const dynamic = 'force-dynamic'

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const TABS = [
  { value: 'incoming', label: 'Requests' },
  { value: 'outgoing', label: 'Sent' },
  { value: 'accepted', label: 'Connections' },
  { value: 'blocked', label: 'Blocked' },
] as const

export default async function ConnectionsPage({ searchParams }: PageProps) {
  const actor = await getCurrentUser()
  const params = await searchParams
  const raw = Array.isArray(params.tab) ? params.tab[0] : params.tab
  const tab = TABS.find((t) => t.value === raw)?.value ?? 'incoming'

  if (!actor) {
    return (
      <main id="main" className="mx-auto w-full max-w-2xl px-4 py-12 sm:px-6">
        <h1 className="text-2xl font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
          Connections
        </h1>
        <p className="mt-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
          <Link href="/signin" className="underline" style={{ color: 'var(--accent)' }}>
            Sign in
          </Link>{' '}
          to see who wants to work with you.
        </p>
      </main>
    )
  }

  // Incoming requests are the only tab with a pending decision, so its count is
  // fetched regardless of which tab is open and shown on the tab itself.
  const [incoming, current, blocked] = await Promise.all([
    listConnections(actor, { status: 'PENDING', direction: 'INCOMING' }),
    tab === 'incoming'
      ? listConnections(actor, { status: 'PENDING', direction: 'INCOMING' })
      : tab === 'outgoing'
        ? listConnections(actor, { status: 'PENDING', direction: 'OUTGOING' })
        : tab === 'accepted'
          ? listConnections(actor, { status: 'ACCEPTED' })
          : Promise.resolve({ items: [], nextCursor: null }),
    tab === 'blocked' ? listBlocked(actor) : Promise.resolve({ items: [], nextCursor: null }),
  ])

  const people = tab === 'blocked' ? blocked.items : current.items
  const avatarUrls = await resolveAssetUrls(
    people.map((entry) =>
      'person' in entry ? entry.person.profile?.avatarAssetId : entry.profile?.avatarAssetId,
    ),
  )

  return (
    <main id="main" className="mx-auto w-full max-w-2xl px-4 py-8 sm:px-6">
      <h1 className="feed-title shout neon">Connections</h1>
      <p className="mt-2 mb-6 text-sm" style={{ color: 'var(--text-secondary)' }}>
        A connection is mutual — both sides have to agree. Following is not.
      </p>

      <div className="scroll-x mb-6 flex gap-2 pb-1">
        {TABS.map((option) => (
          <Link
            key={option.value}
            href={`/app/connections?tab=${option.value}`}
            className="shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium"
            style={{
              borderColor: tab === option.value ? 'var(--accent)' : 'var(--border-subtle)',
              backgroundColor: tab === option.value ? 'var(--accent-soft)' : 'transparent',
              color: tab === option.value ? 'var(--accent)' : 'var(--text-secondary)',
            }}
          >
            {option.label}
            {option.value === 'incoming' && incoming.items.length > 0
              ? ` (${incoming.items.length})`
              : ''}
          </Link>
        ))}
      </div>

      {people.length === 0 ? (
        <p
          className="rounded-[var(--radius-card)] border p-8 text-center text-sm"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
        >
          {tab === 'incoming'
            ? 'Nobody is waiting on you. Enjoy the quiet.'
            : tab === 'outgoing'
              ? 'You have not asked anyone yet.'
              : tab === 'accepted'
                ? 'No connections yet. Go and be charming.'
                : 'You have not blocked anyone.'}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {people.map((entry) => {
            const person = 'person' in entry ? entry.person : entry
            const connectionId = 'connectionId' in entry ? entry.connectionId : null
            const avatarId = person.profile?.avatarAssetId ?? null
            const avatar = avatarId ? avatarUrls.get(avatarId) : null

            return (
              <li
                key={connectionId ?? person.id}
                className="edge-light flex items-center gap-3 rounded-[var(--radius-card)] border p-3"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
              >
                <Link
                  href={`/u/${person.handle}`}
                  className="size-11 shrink-0 overflow-hidden rounded-full"
                  style={{ backgroundColor: 'var(--surface-inset)' }}
                >
                  {avatar ? (
                    // eslint-disable-next-line @next/next/no-img-element -- generated demo avatars are already sized
                    <img src={avatar} alt="" className="duotone size-full object-cover" />
                  ) : null}
                </Link>

                <div className="min-w-0 flex-1">
                  <Link
                    href={`/u/${person.handle}`}
                    className="block truncate text-sm font-medium hover:underline"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {person.displayName}
                  </Link>
                  <span className="block truncate text-xs" style={{ color: 'var(--text-muted)' }}>
                    @{person.handleDisplay ?? person.handle}
                  </span>
                </div>

                {tab === 'blocked' ? (
                  <UnblockButton userId={person.id} />
                ) : connectionId ? (
                  <ConnectionActions
                    connectionId={connectionId}
                    mode={tab === 'incoming' ? 'respond' : 'withdraw'}
                  />
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </main>
  )
}
