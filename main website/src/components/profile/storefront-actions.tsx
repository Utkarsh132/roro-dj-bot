'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { Spinner } from '@/components/ui'
import { errorMessage, sendJson } from '@/components/cart/cart-client'
import { SafetyMenu } from './safety-menu'

/**
 * Follow, connect and message for somebody else's storefront.
 *
 * Follow and message are real: `/api/follow` and `/api/conversations` both exist
 * and both take only the other person's id — the actor is the session, and the
 * services own blocks, self-follows and deduplication. Connect posts to
 * `/api/connections`, which is a request rather than an instant link: the other
 * person has to accept, so the button reports "Requested" and stops there.
 *
 * The follower count in the header is server-rendered, so a successful write is
 * followed by `router.refresh()` rather than by incrementing a number here.
 */

interface FollowResponse {
  changed: boolean
  followerCount: number
}

interface ConversationResponse {
  conversation: { id: string }
  created: boolean
}

interface ConnectionResponse {
  connection: { id: string; status: string }
}

interface StorefrontActionsProps {
  userId: string
  displayName: string
  isBlocked?: boolean
  isFollowing: boolean
  isConnected: boolean
  isSignedIn: boolean
}

export function StorefrontActions({
  userId,
  displayName,
  isBlocked = false,
  isFollowing,
  isConnected,
  isSignedIn,
}: StorefrontActionsProps) {
  const router = useRouter()
  const pathname = usePathname()
  const [isRefreshing, startTransition] = useTransition()
  const [following, setFollowing] = useState(isFollowing)
  const [pending, setPending] = useState<'follow' | 'message' | 'connect' | null>(null)
  const [requested, setRequested] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const busy = pending !== null || isRefreshing

  async function sendConnectionRequest(): Promise<void> {
    if (!isSignedIn) {
      setError('Sign in to send a connection request.')
      return
    }
    setError(null)
    setPending('connect')

    try {
      // A connection is mutual, so this only ever creates a PENDING row — the
      // button says "Requested" rather than "Connected" until they accept.
      await sendJson<ConnectionResponse>('/api/connections', 'POST', {
        targetUserId: userId,
        message: null,
      })
      setRequested(true)
      startTransition(() => router.refresh())
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setPending(null)
    }
  }

  async function toggleFollow(): Promise<void> {
    const next = !following
    setFollowing(next)
    setError(null)
    setPending('follow')

    try {
      await sendJson<FollowResponse>(
        next ? '/api/follow' : `/api/follow?userId=${encodeURIComponent(userId)}`,
        next ? 'POST' : 'DELETE',
        // As with the saved-tracks route, DELETE carries its id in the query.
        next ? { userId } : undefined,
      )
      startTransition(() => router.refresh())
    } catch (cause) {
      setFollowing(!next)
      setError(errorMessage(cause))
    } finally {
      setPending(null)
    }
  }

  async function openConversation(): Promise<void> {
    setError(null)
    setPending('message')
    try {
      const result = await sendJson<ConversationResponse>('/api/conversations', 'POST', {
        recipientId: userId,
      })
      router.push(`/app/messages/${result.conversation.id}`)
    } catch (cause) {
      setError(errorMessage(cause))
      setPending(null)
    }
  }

  const connect = (
    <button
      type="button"
      onClick={sendConnectionRequest}
      disabled={busy || isConnected || requested || !isSignedIn}
      className="rounded-[var(--radius-control)] border px-4 py-2 text-sm font-semibold disabled:opacity-60"
      style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
      title={isSignedIn ? undefined : 'Sign in to send a connection request'}
    >
      {pending === 'connect' ? (
        <Spinner size="sm" />
      ) : isConnected ? (
        'Connected'
      ) : requested ? (
        'Requested'
      ) : (
        'Connect'
      )}
    </button>
  )

  if (!isSignedIn) {
    const signInHref = `/signin?next=${encodeURIComponent(pathname)}`
    return (
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <Link
            href={signInHref}
            className="rounded-[var(--radius-control)] px-4 py-2 text-sm font-semibold"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
          >
            Sign in to follow
          </Link>
          <Link
            href={signInHref}
            className="rounded-[var(--radius-control)] border px-4 py-2 text-sm font-semibold"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          >
            Sign in to message
          </Link>
        </div>
        {connect}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={toggleFollow}
          disabled={busy}
          aria-pressed={following}
          className="inline-flex items-center gap-2 rounded-[var(--radius-control)] px-4 py-2 text-sm font-semibold transition-opacity disabled:pointer-events-none disabled:opacity-60"
          style={
            following
              ? { border: '1px solid var(--border-strong)', color: 'var(--text-primary)' }
              : { backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }
          }
        >
          {pending === 'follow' ? <Spinner size="sm" /> : null}
          {following ? 'Following' : 'Follow'}
        </button>

        <button
          type="button"
          onClick={openConversation}
          disabled={busy}
          className="inline-flex items-center gap-2 rounded-[var(--radius-control)] border px-4 py-2 text-sm font-semibold transition-opacity disabled:pointer-events-none disabled:opacity-60"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
        >
          {pending === 'message' ? <Spinner size="sm" /> : null}
          {pending === 'message' ? 'Opening…' : 'Message'}
        </button>

    <SafetyMenu
      userId={userId}
      displayName={displayName}
      isBlocked={isBlocked}
      isSignedIn={isSignedIn}
    />
      </div>

      {connect}

      {error ? (
        <p role="alert" className="text-xs" style={{ color: 'var(--text-primary)' }}>
          {error}
        </p>
      ) : null}

      <p className="sr-only" aria-live="polite">
        {following ? `Following ${displayName}` : `Not following ${displayName}`}
      </p>
    </div>
  )
}
