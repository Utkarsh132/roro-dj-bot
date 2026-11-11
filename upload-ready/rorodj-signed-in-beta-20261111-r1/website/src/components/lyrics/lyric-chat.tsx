'use client'

import { useEffect, useRef, useState } from 'react'
import type { Dictionary } from '@/lib/i18n/dictionaries/en'
import { errorMessage, sendJson } from '@/components/cart/cart-client'

/**
 * Talking to the assistant about the lyric in the box above.
 *
 * The history lives in this component and nowhere else. It is resent with each
 * turn and dropped when the page closes: the server stores no conversation, so
 * a writer's unreleased words are not sitting in a table waiting to be
 * subpoenaed, breached or trained on. That costs a few hundred tokens a turn
 * and is worth it.
 *
 * The turn cap here mirrors the one the route enforces. The client's copy is a
 * courtesy — it keeps the request from being rejected — and the server's is the
 * one that counts.
 */

const MAX_TURNS = 12
const MAX_MESSAGE_LENGTH = 1_000

interface Turn {
  role: 'user' | 'assistant'
  content: string
}

const SUGGESTIONS = [
  'Which two lines are the weakest?',
  'Give me three options for the next line.',
  'What kind of beat would carry this?',
  'Is the chorus doing enough work?',
]

export function LyricChat({ lyrics, t }: { lyrics: string; t: Dictionary['lyrics'] }) {
  const [turns, setTurns] = useState<Turn[]>([])
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const endRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    // Only once there is something to scroll to; on an empty panel this would
    // yank the page down to a heading for no reason.
    if (turns.length > 0) endRef.current?.scrollIntoView({ block: 'nearest' })
  }, [turns])

  async function send(message: string) {
    const trimmed = message.trim()
    if (trimmed.length === 0 || pending) return

    setError(null)
    setDraft('')
    // The user's turn goes up immediately; the history sent to the server is
    // the one from before it, since the new message travels separately.
    const history = turns.slice(-MAX_TURNS)
    setTurns([...turns, { role: 'user', content: trimmed }])
    setPending(true)

    try {
      const result = await sendJson<{ reply: string }>('/api/lyrics/chat', 'POST', {
        message: trimmed,
        history,
        ...(lyrics.trim().length > 0 ? { lyrics: lyrics.trim() } : {}),
      })
      setTurns((current) => [...current, { role: 'assistant', content: result.reply }])
    } catch (cause) {
      setError(errorMessage(cause))
      // The failed turn is rolled back rather than left hanging with no answer,
      // so retrying does not resend it twice.
      setTurns((current) => current.slice(0, -1))
      setDraft(trimmed)
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="mb-10">
      <h2 className="heading-rule mb-4 text-sm font-semibold" style={{ color: 'var(--text-muted)' }}>
        Ask the assistant
      </h2>

      <div
        className="rounded-[var(--radius-card)] border"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
      >
        <div className="max-h-[26rem] overflow-y-auto p-4">
          {turns.length === 0 ? (
            <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
              It has your lyrics. Ask it to tighten a verse, find a rhyme, or say what is not
              working. It writes with you — it does not write for you, and it does not know the
              catalogue.
            </p>
          ) : (
            <ul className="flex flex-col gap-3">
              {turns.map((turn, index) => (
                <li
                  key={index}
                  className={turn.role === 'user' ? 'flex justify-end' : 'flex justify-start'}
                >
                  <div
                    className="max-w-[85%] rounded-[var(--radius-card)] px-3 py-2 text-sm whitespace-pre-wrap"
                    style={
                      turn.role === 'user'
                        ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                        : { backgroundColor: 'var(--surface-inset)', color: 'var(--text-primary)' }
                    }
                  >
                    {turn.content}
                  </div>
                </li>
              ))}
            </ul>
          )}

          {pending ? (
            <p className="mt-3 text-xs" style={{ color: 'var(--text-muted)' }} role="status">
              Thinking…
            </p>
          ) : null}
          <div ref={endRef} />
        </div>

        {turns.length === 0 ? (
          <div className="flex flex-wrap gap-2 px-4 pb-3">
            {SUGGESTIONS.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                onClick={() => void send(suggestion)}
                disabled={pending}
                className="rounded-full px-2.5 py-1 text-[11px] disabled:opacity-50"
                style={{ backgroundColor: 'var(--surface-inset)', color: 'var(--text-secondary)' }}
              >
                {suggestion}
              </button>
            ))}
          </div>
        ) : null}

        <form
          className="flex items-end gap-2 border-t p-3"
          style={{ borderColor: 'var(--border-subtle)' }}
          onSubmit={(event) => {
            event.preventDefault()
            void send(draft)
          }}
        >
          <label htmlFor="lyric-chat-input" className="visually-hidden">
            {t.chatLabel}
          </label>
          <textarea
            id="lyric-chat-input"
            value={draft}
            onChange={(event) => setDraft(event.target.value.slice(0, MAX_MESSAGE_LENGTH))}
            onKeyDown={(event) => {
              // Enter sends, Shift+Enter breaks the line — the convention
              // everywhere else people type into a chat box.
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                void send(draft)
              }
            }}
            rows={2}
            placeholder="Ask about a line, a rhyme, the structure…"
            className="flex-1 resize-none rounded-[var(--radius-control)] border p-2 text-sm outline-none"
            style={{
              borderColor: 'var(--border-subtle)',
              backgroundColor: 'var(--surface-inset)',
              color: 'var(--text-primary)',
            }}
          />
          <button
            type="submit"
            disabled={pending || draft.trim().length === 0}
            className="rounded-[var(--radius-control)] px-4 py-2 text-sm font-semibold disabled:opacity-50"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
          >
            Send
          </button>
        </form>
      </div>

      {error ? (
        <p className="mt-2 text-sm" role="alert" style={{ color: 'var(--color-danger-500)' }}>
          {error}
        </p>
      ) : null}

      <p className="mt-2 text-xs" style={{ color: 'var(--text-muted)' }}>
        {t.chatPrivacy}
      </p>
    </section>
  )
}
