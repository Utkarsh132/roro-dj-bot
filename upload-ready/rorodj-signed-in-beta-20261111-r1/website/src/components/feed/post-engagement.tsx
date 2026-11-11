'use client'

import Link from 'next/link'
import { useId, useState, useTransition } from 'react'
import { Bookmark, Check, Heart, Link2, MessageCircle, Share2 } from 'lucide-react'
import { cn, formatCount } from '@/lib/cn'
import { Avatar } from '@/components/ui'
import { addCommentAction, toggleLikeAction, toggleSaveAction } from '@/app/feed/actions'

/**
 * Like, comment, save and share for a single post.
 *
 * Every number rendered here starts as the database's number and is only
 * replaced by another number the server returned — the actions call
 * `feed-service`, which moves a counter in the same transaction as the row. A
 * signed-out visitor gets links to sign in rather than controls that would fail,
 * and the sharing control copies a real permalink rather than pretending to
 * post somewhere.
 */

export interface CommentView {
  id: string
  parentId: string | null
  authorHandle: string
  authorName: string
  avatarUrl: string | null
  body: string
  /** ISO-8601. Formatted in UTC so server and client markup agree. */
  createdAt: string
  likeCount: number
  replyCount: number
}

export type LikeResult = { ok: true; liked: boolean; likeCount: number } | { ok: false; error: string }
export type SaveResult = { ok: true; saved: boolean; saveCount: number } | { ok: false; error: string }
export type CommentResult = { ok: true; comment: CommentView } | { ok: false; error: string }

export interface PostEngagementProps {
  postId: string
  /** Permalink path, e.g. `/feed/abc123`. Copied by the share control. */
  permalink: string
  signedIn: boolean
  likeCount: number
  commentCount: number
  saveCount: number
  shareCount: number
  viewerLiked: boolean
  viewerSaved: boolean
  /** Ascending by creation, replies included, exactly as stored. */
  comments: CommentView[]
  /** Open the thread on first render — used by the post permalink page. */
  defaultOpen?: boolean
}

const STAMP = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
})

function stamp(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : `${STAMP.format(date)} UTC`
}

export function PostEngagement({
  postId,
  permalink,
  signedIn,
  likeCount,
  commentCount,
  saveCount,
  shareCount,
  viewerLiked,
  viewerSaved,
  comments,
  defaultOpen = false,
}: PostEngagementProps) {
  const [liked, setLiked] = useState(viewerLiked)
  const [likes, setLikes] = useState(likeCount)
  const [saved, setSaved] = useState(viewerSaved)
  const [saves, setSaves] = useState(saveCount)
  const [thread, setThread] = useState<CommentView[]>(comments)
  const [open, setOpen] = useState(defaultOpen)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  const roots = thread.filter((comment) => !comment.parentId)
  const repliesOf = (id: string) => thread.filter((comment) => comment.parentId === id)

  function like() {
    setError(null)
    startTransition(async () => {
      const result = await toggleLikeAction(postId)
      if (!result.ok) {
        setError(result.error)
        return
      }
      setLiked(result.liked)
      setLikes(result.likeCount)
    })
  }

  function save() {
    setError(null)
    startTransition(async () => {
      const result = await toggleSaveAction(postId, saved)
      if (!result.ok) {
        setError(result.error)
        return
      }
      setSaved(result.saved)
      setSaves(result.saveCount)
    })
  }

  async function share() {
    setError(null)
    const url = `${window.location.origin}${permalink}`
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setError(`Copying failed. The link is ${url}`)
    }
  }

  function addReply(parentId: string | null, body: string, done: () => void) {
    setError(null)
    startTransition(async () => {
      const result = await addCommentAction(postId, parentId, body)
      if (!result.ok) {
        setError(result.error)
        return
      }
      setThread((current) => [...current, result.comment])
      done()
    })
  }

  return (
    <div className="mt-3 border-t pt-3" style={{ borderColor: 'var(--border-subtle)' }}>
      <div className="flex flex-wrap items-center gap-1">
        {signedIn ? (
          <ActionButton
            label={liked ? 'Unlike' : 'Like'}
            count={likes}
            active={liked}
            disabled={pending}
            onClick={like}
            icon={<Heart aria-hidden="true" className={cn('size-4', liked && 'fill-current')} />}
          />
        ) : (
          <SignInAction
            label="Like"
            count={likes}
            icon={<Heart aria-hidden="true" className="size-4" />}
          />
        )}

        <ActionButton
          label={open ? 'Hide comments' : 'Comments'}
          count={Math.max(commentCount, roots.length)}
          active={open}
          onClick={() => setOpen((value) => !value)}
          icon={<MessageCircle aria-hidden="true" className="size-4" />}
        />

        {signedIn ? (
          <ActionButton
            label={saved ? 'Remove from saved' : 'Save'}
            count={saves}
            active={saved}
            disabled={pending}
            onClick={save}
            icon={<Bookmark aria-hidden="true" className={cn('size-4', saved && 'fill-current')} />}
          />
        ) : (
          <SignInAction
            label="Save"
            count={saves}
            icon={<Bookmark aria-hidden="true" className="size-4" />}
          />
        )}

        <ActionButton
          label={copied ? 'Link copied' : 'Copy link'}
          count={shareCount}
          active={copied}
          onClick={() => {
            void share()
          }}
          icon={
            copied ? (
              <Check aria-hidden="true" className="size-4" />
            ) : (
              <Share2 aria-hidden="true" className="size-4" />
            )
          }
        />
      </div>

      {error ? (
        <p role="status" className="mt-2 text-xs" style={{ color: 'var(--color-danger-600)' }}>
          {error}
        </p>
      ) : null}

      {open ? (
        <div className="mt-3 flex flex-col gap-3">
          {roots.length === 0 ? (
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              No comments yet.
            </p>
          ) : (
            <ul className="flex flex-col gap-3">
              {roots.map((comment) => (
                <li key={comment.id}>
                  <CommentRow comment={comment} />
                  {repliesOf(comment.id).length > 0 ? (
                    <ul
                      className="mt-2 flex flex-col gap-2 border-l pl-3 sm:pl-4"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      {repliesOf(comment.id).map((reply) => (
                        <li key={reply.id}>
                          <CommentRow comment={reply} compact />
                        </li>
                      ))}
                    </ul>
                  ) : null}

                  {signedIn ? (
                    <Composer
                      placeholder={`Reply to ${comment.authorName}`}
                      pending={pending}
                      onSubmit={(body, done) => addReply(comment.id, body, done)}
                      className="mt-2 pl-3 sm:pl-4"
                      submitLabel="Reply"
                    />
                  ) : null}
                </li>
              ))}
            </ul>
          )}

          {signedIn ? (
            <Composer
              placeholder="Write a comment"
              pending={pending}
              onSubmit={(body, done) => addReply(null, body, done)}
              submitLabel="Comment"
            />
          ) : (
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              <Link href="/signin" className="underline" style={{ color: 'var(--accent)' }}>
                Sign in
              </Link>{' '}
              to join the conversation.
            </p>
          )}
        </div>
      ) : null}

      <Link
        href={permalink}
        className="mt-2 inline-flex items-center gap-1 text-xs underline"
        style={{ color: 'var(--text-muted)' }}
      >
        <Link2 aria-hidden="true" className="size-3" />
        Open post
      </Link>
    </div>
  )
}

function CommentRow({ comment, compact = false }: { comment: CommentView; compact?: boolean }) {
  return (
    <article className="flex min-w-0 gap-2">
      <Avatar name={comment.authorName} src={comment.avatarUrl} size={compact ? 'xs' : 'sm'} />
      <div
        className="min-w-0 flex-1 rounded-[var(--radius-card)] px-3 py-2"
        style={{ backgroundColor: 'var(--surface-inset)' }}
      >
        <p className="flex flex-wrap items-baseline gap-x-2 text-xs">
          <Link
            href={`/u/${comment.authorHandle}`}
            className="font-semibold"
            style={{ color: 'var(--text-primary)' }}
          >
            {comment.authorName}
          </Link>
          <span style={{ color: 'var(--text-muted)' }}>{stamp(comment.createdAt)}</span>
        </p>
        <p className="mt-1 text-sm break-words whitespace-pre-wrap" style={{ color: 'var(--text-secondary)' }}>
          {comment.body}
        </p>
      </div>
    </article>
  )
}

function Composer({
  placeholder,
  pending,
  onSubmit,
  submitLabel,
  className,
}: {
  placeholder: string
  pending: boolean
  onSubmit: (body: string, done: () => void) => void
  submitLabel: string
  className?: string
}) {
  const [value, setValue] = useState('')
  const fieldId = useId()

  return (
    <form
      className={cn('flex items-start gap-2', className)}
      onSubmit={(event) => {
        event.preventDefault()
        const body = value.trim()
        if (!body) return
        onSubmit(body, () => setValue(''))
      }}
    >
      <label className="visually-hidden" htmlFor={fieldId}>
        {placeholder}
      </label>
      <textarea
        id={fieldId}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        placeholder={placeholder}
        rows={1}
        maxLength={2000}
        className="min-h-10 w-full min-w-0 resize-y rounded-[var(--radius-control)] border px-3 py-2 text-sm"
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--surface-raised)',
          color: 'var(--text-primary)',
        }}
      />
      <button
        type="submit"
        disabled={pending || value.trim().length === 0}
        className="h-10 shrink-0 rounded-[var(--radius-control)] px-3 text-xs font-semibold disabled:opacity-50"
        style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
      >
        {submitLabel}
      </button>
    </form>
  )
}

function ActionButton({
  label,
  count,
  icon,
  active,
  disabled,
  onClick,
}: {
  label: string
  count: number
  icon: React.ReactNode
  active?: boolean
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={`${label} (${count})`}
      className="inline-flex items-center gap-1.5 rounded-[var(--radius-control)] px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50"
      style={{ color: active ? 'var(--accent)' : 'var(--text-secondary)' }}
    >
      {icon}
      <span className="tabular-nums">{formatCount(count)}</span>
    </button>
  )
}

function SignInAction({
  label,
  count,
  icon,
}: {
  label: string
  count: number
  icon: React.ReactNode
}) {
  return (
    <Link
      href="/signin"
      aria-label={`Sign in to ${label.toLowerCase()} — ${count} so far`}
      className="inline-flex items-center gap-1.5 rounded-[var(--radius-control)] px-2.5 py-1.5 text-xs font-medium"
      style={{ color: 'var(--text-secondary)' }}
    >
      {icon}
      <span className="tabular-nums">{formatCount(count)}</span>
    </Link>
  )
}
