import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { LyricLabWorkspace } from './lyric-lab-workspace'

vi.mock('./dj-copilot', () => ({
  DjCopilot: ({ sessionHint, visible }: { sessionHint: string | null; visible: boolean }) => (
    <span data-session-hint={sessionHint} data-copilot-visible={String(visible)}>Test Copilot</span>
  ),
}))

describe('Lyric Lab outer workspace', () => {
  it('opens the owned conversation in the visible Copilot panel while retaining Find beats', () => {
    const html = renderToStaticMarkup(
      <LyricLabWorkspace copilotSession="saved-conversation">
        <textarea aria-label="Your lyrics" />
      </LyricLabWorkspace>,
    )

    expect(html).toMatch(/id="lyrics-tab-dj"[^>]*aria-selected="true"[^>]*aria-controls="lyrics-panel-dj"/)
    expect(html).toContain('data-session-hint="saved-conversation" data-copilot-visible="true"')
    expect(html).toMatch(/id="lyrics-panel-beats"[^>]*\bhidden=""[^>]*><textarea aria-label="Your lyrics"/)
  })

  it('keeps the optional external assistant disclosure conditional and feedback private by default', () => {
    const render = (assistantEnabled: boolean) => renderToStaticMarkup(
      <LyricLabWorkspace assistantEnabled={assistantEnabled}>Find beats</LyricLabWorkspace>,
    )

    expect(render(false)).not.toContain('OpenAI')
    expect(render(true)).toContain('sends lyrics to OpenAI only when you ask')
    expect(render(false)).toContain('<details class="lyric-lab-help">')
    expect(render(false)).toContain('href="/feedback" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"')
  })
})
