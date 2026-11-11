import { describe, expect, it } from 'vitest'
import { parseFrontMatter, renderMarkdown } from './blog'

/**
 * The renderer is hand-written, so these tests are the reason it is allowed to
 * be. Two things are being pinned down: that supported syntax produces the
 * markup an article needs, and — the part that actually matters — that nothing
 * else can produce markup at all.
 */

describe('parseFrontMatter', () => {
  it('reads scalars, inline arrays and booleans, and returns the rest as body', () => {
    const { data, body } = parseFrontMatter(
      ['---', 'title: Beats verkaufen', 'tags: [gema, steuern]', 'draft: true', '---', '', 'Erster Absatz.'].join('\n'),
    )

    expect(data.title).toBe('Beats verkaufen')
    expect(data.tags).toEqual(['gema', 'steuern'])
    expect(data.draft).toBe(true)
    expect(body.trim()).toBe('Erster Absatz.')
  })

  it('reads a dash list under a bare key', () => {
    const { data } = parseFrontMatter(['---', 'tags:', '  - gema', '  - psttg', '---', 'Text.'].join('\n'))
    expect(data.tags).toEqual(['gema', 'psttg'])
  })

  it('strips quotes so a value containing a colon can be written safely', () => {
    const { data } = parseFrontMatter(['---', 'title: "Steuern: der Teil danach"', '---'].join('\n'))
    expect(data.title).toBe('Steuern: der Teil danach')
  })

  it('ignores comment lines inside the header', () => {
    const { data } = parseFrontMatter(['---', '# noch nicht fertig', 'title: Entwurf', '---'].join('\n'))
    expect(data.title).toBe('Entwurf')
    expect(Object.keys(data)).toEqual(['title'])
  })

  it('treats a file with no header as pure body', () => {
    const { data, body } = parseFrontMatter('Nur Text.\n')
    expect(data).toEqual({})
    expect(body).toBe('Nur Text.\n')
  })

  it('treats an unterminated header as body, so the mistake is visible', () => {
    const source = '---\ntitle: kaputt\nText ohne Abschluss.'
    const { data, body } = parseFrontMatter(source)
    expect(data).toEqual({})
    expect(body).toBe(source)
  })

  it('normalises CRLF and a leading BOM', () => {
    const { data, body } = parseFrontMatter('﻿---\r\ntitle: Windows\r\n---\r\nText.\r\n')
    expect(data.title).toBe('Windows')
    expect(body).toBe('Text.\n')
  })
})

describe('renderMarkdown — escaping', () => {
  it('escapes markup in prose', () => {
    expect(renderMarkdown('Ein <script>alert(1)</script> im Text.')).toBe(
      '<p>Ein &lt;script&gt;alert(1)&lt;/script&gt; im Text.</p>',
    )
  })

  it('escapes markup inside code spans and code blocks', () => {
    expect(renderMarkdown('`<b>`')).toBe('<p><code>&lt;b&gt;</code></p>')
    expect(renderMarkdown('```\n<b>\n```')).toBe('<pre><code>&lt;b&gt;</code></pre>')
  })

  it('escapes markup in headings, list items and quotes', () => {
    expect(renderMarkdown('## <em>Titel')).toBe('<h2>&lt;em&gt;Titel</h2>')
    expect(renderMarkdown('- <img>')).toBe('<ul><li>&lt;img&gt;</li></ul>')
    expect(renderMarkdown('> <hr>')).toBe('<blockquote><p>&lt;hr&gt;</p></blockquote>')
  })
})

describe('renderMarkdown — blocks', () => {
  it('joins soft-wrapped lines into one paragraph', () => {
    expect(renderMarkdown('Erste Zeile\nzweite Zeile.')).toBe('<p>Erste Zeile zweite Zeile.</p>')
  })

  it('splits paragraphs on a blank line', () => {
    expect(renderMarkdown('Eins.\n\nZwei.')).toBe('<p>Eins.</p>\n<p>Zwei.</p>')
  })

  it('renders h2 and h3, and folds every other level into one of them', () => {
    // The page owns the <h1>, and nothing here styles h4 and below.
    expect(renderMarkdown('# Eins')).toBe('<h2>Eins</h2>')
    expect(renderMarkdown('## Zwei')).toBe('<h2>Zwei</h2>')
    expect(renderMarkdown('### Drei')).toBe('<h3>Drei</h3>')
    expect(renderMarkdown('##### Fünf')).toBe('<h3>Fünf</h3>')
  })

  it('renders unordered and ordered lists', () => {
    expect(renderMarkdown('- eins\n- zwei')).toBe('<ul><li>eins</li><li>zwei</li></ul>')
    expect(renderMarkdown('1. eins\n2. zwei')).toBe('<ol><li>eins</li><li>zwei</li></ol>')
  })

  it('keeps the number an ordered list actually starts at', () => {
    expect(renderMarkdown('3. drei\n4. vier')).toBe('<ol start="3"><li>drei</li><li>vier</li></ol>')
  })

  it('flattens an indented list rather than mangling it', () => {
    expect(renderMarkdown('- eins\n  - eins b')).toBe('<ul><li>eins</li><li>eins b</li></ul>')
  })

  it('lets a heading end the paragraph above it without a blank line', () => {
    expect(renderMarkdown('Text.\n## Titel')).toBe('<p>Text.</p>\n<h2>Titel</h2>')
  })

  it('renders blocks inside a blockquote', () => {
    expect(renderMarkdown('> Zitat.\n>\n> - Punkt')).toBe(
      '<blockquote><p>Zitat.</p>\n<ul><li>Punkt</li></ul></blockquote>',
    )
  })

  it('keeps the language of a fenced block as a class', () => {
    expect(renderMarkdown('```ts\nconst a = 1\n```')).toBe(
      '<pre><code class="language-ts">const a = 1</code></pre>',
    )
  })

  it('closes an unterminated fence at the end of the file', () => {
    // The alternative is a <pre> that never opens and a page that ends mid-tag.
    expect(renderMarkdown('```\nnoch offen')).toBe('<pre><code>noch offen</code></pre>')
  })
})

describe('renderMarkdown — inline', () => {
  it('renders bold, italic and inline code', () => {
    expect(renderMarkdown('**fett** und *kursiv* und `code`')).toBe(
      '<p><strong>fett</strong> und <em>kursiv</em> und <code>code</code></p>',
    )
  })

  it('renders underscore emphasis only at a word boundary', () => {
    expect(renderMarkdown('_kursiv_')).toBe('<p><em>kursiv</em></p>')
    // A filename must survive a blog post about filenames.
    expect(renderMarkdown('mix_master_final.wav')).toBe('<p>mix_master_final.wav</p>')
  })

  it('does not read markup out of a code span', () => {
    expect(renderMarkdown('`**nicht fett**`')).toBe('<p><code>**nicht fett**</code></p>')
  })

  it('renders links and keeps an underscore in the target intact', () => {
    expect(renderMarkdown('[FAQ](/faq)')).toBe('<p><a href="/faq">FAQ</a></p>')
    expect(renderMarkdown('[x](https://example.com/a_b_c)')).toBe(
      '<p><a href="https://example.com/a_b_c">x</a></p>',
    )
    expect(renderMarkdown('[Mail](mailto:hallo@example.com)')).toBe(
      '<p><a href="mailto:hallo@example.com">Mail</a></p>',
    )
  })

  it('drops a link whose target we will not emit, and keeps its words', () => {
    // The target ends at the first `)`, so the second one is left over as text.
    // Ugly, and exactly right: the link is gone and nothing half-open remains.
    expect(renderMarkdown('[klick](javascript:alert(1))')).toBe('<p>klick)</p>')
    expect(renderMarkdown('[klick](data:text/html,<b>)')).toBe('<p>klick</p>')
    // Whitespace and control characters are how a scheme check gets walked past.
    expect(renderMarkdown('[klick](java\tscript:alert(1))')).toBe('<p>klick)</p>')
  })

  it('escapes a target that is allowed but contains an ampersand', () => {
    expect(renderMarkdown('[s](/search?q=a&t=b)')).toBe('<p><a href="/search?q=a&amp;t=b">s</a></p>')
  })
})

describe('renderMarkdown — degradation', () => {
  it('emits an unmatched delimiter as a literal character', () => {
    expect(renderMarkdown('3 * 4 = 12')).toBe('<p>3 * 4 = 12</p>')
    expect(renderMarkdown('**offen')).toBe('<p>**offen</p>')
    expect(renderMarkdown('ein ` Backtick')).toBe('<p>ein ` Backtick</p>')
    expect(renderMarkdown('[label](kein-schema')).toBe('<p>[label](kein-schema</p>')
  })

  it('reads unsupported syntax as text instead of guessing', () => {
    expect(renderMarkdown('| a | b |')).toBe('<p>| a | b |</p>')
    expect(renderMarkdown('---')).toBe('<p>---</p>')
    // Images are not supported; the alt text is what a reader loses least by.
    expect(renderMarkdown('![alt](/x.png)')).toBe('<p>!<a href="/x.png">alt</a></p>')
  })

  it('never leaves an unclosed tag, whatever it is given', () => {
    const hostile = '**[`<a>`](javascript:x) *_ ``` \n> ** [ ] ( ) _*'
    const html = renderMarkdown(hostile)
    const opened = (html.match(/<[a-z]/g) ?? []).length
    const closed = (html.match(/<\/[a-z]/g) ?? []).length
    expect(opened).toBe(closed)
  })
})
