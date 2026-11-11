'use client'

import { useState, type ReactNode } from 'react'
import { DjCopilot } from './dj-copilot'

export function LyricLabWorkspace({ children, copilotSession = null }: { children: ReactNode; copilotSession?: string | null }) {
  const [tab, setTab] = useState<'dj' | 'beats'>('dj')
  return (
    <>
      <div role="tablist" aria-label="Lyric Lab tools" className="mb-5 flex gap-2 border-b pb-3" style={{ borderColor: 'var(--border-subtle)' }}>
        {([['dj', 'DJ Copilot'], ['beats', 'Find beats']] as const).map(([id, label]) => (
          <button key={id} id={`lyrics-tab-${id}`} type="button" role="tab" aria-selected={tab === id}
            aria-controls={`lyrics-panel-${id}`} tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
            onKeyDown={event => {
              if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
                event.preventDefault()
                const next = event.key === 'Home' ? 'dj' : event.key === 'End' ? 'beats' : tab === 'dj' ? 'beats' : 'dj'
                setTab(next)
                document.getElementById(`lyrics-tab-${next}`)?.focus()
              }
            }}
            className="rounded-full px-5 py-2 text-sm font-semibold"
            style={{ fontFamily: 'var(--font-nav)', background: tab === id ? 'var(--accent)' : 'var(--surface-raised)', color: tab === id ? 'var(--accent-contrast)' : 'var(--text-secondary)' }}>
            {label}
          </button>
        ))}
      </div>
      <div id="lyrics-panel-dj" role="tabpanel" aria-labelledby="lyrics-tab-dj" hidden={tab !== 'dj'}><DjCopilot sessionHint={copilotSession} /></div>
      <div id="lyrics-panel-beats" role="tabpanel" aria-labelledby="lyrics-tab-beats" hidden={tab !== 'beats'} className="max-w-4xl">{children}</div>
    </>
  )
}
