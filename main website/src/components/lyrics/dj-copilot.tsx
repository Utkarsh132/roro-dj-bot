'use client'

import dynamic from 'next/dynamic'
import './copilot-native.css'

const NativeCopilot = dynamic(() => import('./copilot/App'), {
  ssr: false,
  loading: () => <p className="copilot-loading" role="status">Opening your music workspace…</p>,
})

export function DjCopilot({ sessionHint = null, visible = true }: { sessionHint?: string | null; visible?: boolean }) {
  return (
    <section className="copilot-native" aria-label="DJ Copilot workspace">
      <NativeCopilot key={sessionHint ?? 'new-conversation'} sessionHint={sessionHint ?? undefined} visible={visible} />
    </section>
  )
}
