import type { Metadata } from 'next'
import { getDictionary } from '@/lib/i18n/server'
import { LyricLab } from '@/components/lyrics/lyric-lab'
import { LyricLabWorkspace } from '@/components/lyrics/lyric-lab-workspace'
import { llmConfigured } from '@/lib/llm'
import { youtubeConfigured } from '@/lib/youtube'

export const metadata: Metadata = {
  title: 'Lyric lab',
  description: 'Develop your music ideas with DJ Copilot and find beats that fit your lyrics.',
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
    <main id="main" className="lyric-lab-page mx-auto w-full max-w-6xl px-4 sm:px-6">
      <header className="lyric-lab-heading">
        <h1>Lyric lab</h1>
        <p>Develop your music ideas or find beats that fit your lyrics.</p>
      </header>

      <LyricLabWorkspace copilotSession={copilotSession} assistantEnabled={assistantEnabled}>
        <LyricLab assistantEnabled={assistantEnabled} youtubeEnabled={youtubeEnabled} t={(await getDictionary()).lyrics} />
      </LyricLabWorkspace>
    </main>
  )
}
