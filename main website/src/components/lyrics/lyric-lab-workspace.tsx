'use client'

import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { DjCopilot } from './dj-copilot'
import { RECORDER_RELEASE_ENABLED } from './copilot/responseRecovery'
import './lyric-lab-workspace.css'

const tabs = [
  { id: 'dj', label: 'DJ Copilot' },
  { id: 'beats', label: 'Find beats' },
] as const
type Tab = typeof tabs[number]['id']

interface WorkspaceProps {
  children: ReactNode
  copilotSession?: string | null
  assistantEnabled?: boolean
}

export function LyricLabWorkspace({ children, copilotSession = null, assistantEnabled = false }: WorkspaceProps) {
  const [tab, setTab] = useState<Tab>('dj')
  const buttons = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({})
  const copilotVisible = tab === 'dj'

  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const next = event.key === 'Home' ? 'dj' : event.key === 'End' ? 'beats' : copilotVisible ? 'beats' : 'dj'
    setTab(next)
    buttons.current[next]?.focus()
  }

  return (
    <>
      <div className="lyric-lab-navigation">
        <div role="tablist" aria-label="Lyric Lab tools" className="lyric-lab-tabs">
          {tabs.map(({ id, label }) => (
            <button
              key={id}
              ref={button => { buttons.current[id] = button }}
              id={`lyrics-tab-${id}`}
              type="button"
              role="tab"
              aria-selected={tab === id}
              aria-controls={`lyrics-panel-${id}`}
              tabIndex={tab === id ? 0 : -1}
              onClick={() => setTab(id)}
              onKeyDown={navigateTabs}
            >
              {label}
            </button>
          ))}
        </div>
        <details className="lyric-lab-help">
          <summary>Privacy &amp; help</summary>
          <div className="lyric-lab-help-content">
            <p>DJ Copilot keeps saved conversations and audio measurements private to your RORO account. Spoken answers use those saved replies.</p>
            {!RECORDER_RELEASE_ENABLED && <p>Live microphone capture is not included in this release.</p>}
            <p>Find beats uses your lyrics to match the catalogue for that request, without storing them or sharing them with producers.</p>
            {assistantEnabled && <p>The optional lyric assistant sends lyrics to OpenAI only when you ask for a reading or a reply.</p>}
            <p><strong>Copilot beta.</strong> Musical or factual guidance can be wrong. Availability and usage limits apply.</p>
            <p><a href="/feedback" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" aria-label="Send feedback (opens in a new tab)">Send feedback</a>. Include only details you want RORO to review.</p>
          </div>
        </details>
      </div>
      <div id="lyrics-panel-dj" role="tabpanel" aria-labelledby="lyrics-tab-dj" hidden={!copilotVisible}>
        <DjCopilot sessionHint={copilotSession} visible={copilotVisible} />
      </div>
      <div id="lyrics-panel-beats" role="tabpanel" aria-labelledby="lyrics-tab-beats" hidden={copilotVisible} className="max-w-4xl">
        {children}
      </div>
    </>
  )
}
