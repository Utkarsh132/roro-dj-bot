import type { Metadata } from 'next'
import { getDictionary } from '@/lib/i18n/server'
import { LyricLab } from '@/components/lyrics/lyric-lab'
import { LyricLabWorkspace } from '@/components/lyrics/lyric-lab-workspace'
import { llmConfigured } from '@/lib/llm'
import { youtubeConfigured } from '@/lib/youtube'

export const metadata: Metadata = {
  title: 'Lyric lab',
  description: 'Paste your lyrics and find beats and producers that actually fit them.',
  // The root layout sets `canonical: '/'`, and metadata is inherited, so a
  // page without this line tells a crawler it is a duplicate of the home
  // page — while the sitemap simultaneously recommends this URL. Every route
  // listed in `app/sitemap.ts` needs its own.
  alternates: { canonical: '/lyrics' },
}

export default async function LyricsPage({ searchParams }: { searchParams: Promise<{ preview_session?: string | string[] }> }) {
  // Read here rather than in the client component: both checks are server-only,
  // and a deployment without the keys should render a page with no assistant
  // rather than buttons that return 501.
  const assistantEnabled = llmConfigured()
  const youtubeEnabled = youtubeConfigured()
  const hint = (await searchParams).preview_session
  const copilotSession = typeof hint === 'string' && /^[A-Za-z0-9_-]{3,100}$/.test(hint) ? hint : null

  return (
    <main id="main" className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
      <h1 className="feed-title shout neon">Lyric lab</h1>
      <p className="mt-2 mb-2 max-w-2xl text-sm" style={{ color: 'var(--text-secondary)' }}>
        Develop your ideas with DJ Copilot, or match your lyrics with beats and producers.
      </p>
      <p className="mb-8 max-w-2xl text-xs" style={{ color: 'var(--text-muted)' }}>
        Find beats analyses your lyrics for that request only, without storing them or showing
        them to producers. DJ Copilot keeps conversations and measured audio evidence private to your RORO account.
        {assistantEnabled
          ? ' The assistant panels are separate and opt-in — reading your lyrics with the assistant, or asking it a question, sends them to OpenAI for that request, and nothing is sent until you ask for it.'
          : ''}
      </p>

      <LyricLabWorkspace copilotSession={copilotSession}>
        <LyricLab assistantEnabled={assistantEnabled} youtubeEnabled={youtubeEnabled} t={(await getDictionary()).lyrics} />
      </LyricLabWorkspace>
    </main>
  )
}
