import 'server-only'

import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { cache } from 'react'
import { getEnv } from './env'

/**
 * The blog: plain Markdown files on disk, plus the renderer that turns them
 * into HTML.
 *
 * Two decisions shape this file.
 *
 * Articles are `.md` files under `content/blog/`, not database rows. The person
 * writing them is the founder, in an editor, committing to git. A CMS would add
 * an account to manage, a deploy hook to debug and a second place where the
 * site's text can disagree with itself. A file is reviewable in a pull request
 * and diffable when a legal figure changes — which, for the articles this blog
 * exists to publish, it will.
 *
 * The Markdown renderer is written here rather than installed. An article needs
 * nine constructs: headings, paragraphs, bold, italic, inline code, links,
 * lists, quotes, code blocks. A general-purpose parser brings a dependency, a
 * transitive tree and a sanitiser to configure, in exchange for syntax nobody
 * on this project will type. Anything unsupported degrades to plain text and
 * never to half-open markup, so a typo in an article costs a stray asterisk
 * rather than a broken page.
 *
 * Everything is escaped before it becomes HTML. The files are author-controlled,
 * so escaping is not the last line of defence here — it is the correct default,
 * and it keeps the rule that holds everywhere else in this codebase: no path
 * ever emits markup it did not build itself.
 */

/** Where the founder's articles live, relative to the repo root. */
const CONTENT_DIR = path.join(process.cwd(), 'content', 'blog')

/** Rough German prose rate. Only ever used for a "5 Min." hint, never for maths. */
const WORDS_PER_MINUTE = 200

/**
 * Thrown when an article's front matter is unusable.
 *
 * Loud on purpose. A missing description or a mistyped date is a silent SEO
 * defect nobody notices for months; a failed build is noticed immediately and
 * names both the file and the field.
 */
export class BlogContentError extends Error {
  constructor(file: string, problem: string) {
    super(`content/blog/${file}: ${problem}`)
    this.name = 'BlogContentError'
  }
}

export interface BlogPost {
  /** URL segment, and the identity a canonical points at — never change it after publishing. */
  slug: string
  title: string
  /** Meta description and listing teaser. One sentence, written for the SERP. */
  description: string
  /** Publication date as written in the file, `YYYY-MM-DD`. */
  date: string
  /** Last material revision. Equals `date` until the article is actually revised. */
  updated: string
  /** `date` as a full ISO timestamp, for openGraph and JSON-LD. */
  publishedAt: string
  /** `updated` as a full ISO timestamp, for openGraph and JSON-LD. */
  updatedAt: string
  tags: string[]
  author: string
  /** Drafts are readable in development and invisible in production. */
  draft: boolean
  readingMinutes: number
  /** Rendered, escaped HTML of the article body. */
  html: string
}

/* -------------------------------------------------------------------------- */
/* Front matter                                                               */
/* -------------------------------------------------------------------------- */

export type FrontMatterValue = string | string[] | boolean
export type FrontMatter = Record<string, FrontMatterValue>

const FENCE = /^-{3,}\s*$/

/**
 * Split `---` front matter from the article body.
 *
 * This is not a YAML parser and does not try to be one. It reads the handful of
 * shapes a post header actually uses: `key: value`, quoted values, `[a, b]`,
 * `true`/`false`, and dash-prefixed items under a bare key. A file without front
 * matter is not an error here — it is a body with no metadata, and validation
 * further down decides what to do about that.
 */
export function parseFrontMatter(source: string): { data: FrontMatter; body: string } {
  // Editors disagree about line endings and some tools prepend a BOM.
  // Normalising once means every rule below can assume a plain `\n`.
  const normalised = source.replace(/^﻿/, '').replace(/\r\n?/g, '\n')
  const lines = normalised.split('\n')

  if (lines.length === 0 || !FENCE.test(lines[0])) {
    return { data: {}, body: normalised }
  }

  const closing = lines.findIndex((line, index) => index > 0 && FENCE.test(line))
  if (closing < 0) {
    // An unterminated header would otherwise swallow the whole article. Treating
    // it as body puts the mistake on the page instead of hiding it.
    return { data: {}, body: normalised }
  }

  const data: FrontMatter = {}
  let pendingListKey: string | null = null

  for (const line of lines.slice(1, closing)) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue

    const item = /^\s*-\s+(.*)$/.exec(line)
    if (item && pendingListKey) {
      const list = data[pendingListKey]
      if (Array.isArray(list)) list.push(unquote(item[1].trim()))
      continue
    }

    const pair = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line)
    if (!pair) continue

    const key = pair[1]
    const raw = pair[2].trim()

    if (raw === '') {
      // `tags:` alone on a line opens a dash list on the lines that follow.
      data[key] = []
      pendingListKey = key
      continue
    }

    pendingListKey = null
    data[key] = parseScalar(raw)
  }

  return { data, body: lines.slice(closing + 1).join('\n') }
}

function parseScalar(raw: string): FrontMatterValue {
  if (raw === 'true') return true
  if (raw === 'false') return false

  if (raw.startsWith('[') && raw.endsWith(']')) {
    return raw
      .slice(1, -1)
      .split(',')
      .map((entry) => unquote(entry.trim()))
      .filter((entry) => entry.length > 0)
  }

  return unquote(raw)
}

function unquote(value: string): string {
  const quoted = /^"(.*)"$/.exec(value) ?? /^'(.*)'$/.exec(value)
  return quoted ? quoted[1] : value
}

/* -------------------------------------------------------------------------- */
/* Markdown                                                                   */
/* -------------------------------------------------------------------------- */

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Link targets we are willing to emit.
 *
 * An allow-list, not a deny-list. `javascript:` and `data:` are the obvious
 * hostile schemes, but the set of schemes a browser understands is not fixed,
 * so only the four shapes an article actually uses get through. Everything else
 * keeps its label and loses its link.
 */
const ALLOWED_HREF = /^(?:https?:\/\/\S+|mailto:\S+|\/\S*|#\S+)$/i

/** Control characters, quotes and brackets — the ways a prefix check gets walked past. */
const UNSAFE_HREF_CHARS = /[\u0000-\u001F\u007F<>"'`\s]/

function safeHref(raw: string): string | null {
  const href = raw.trim()
  if (href.length === 0 || href.length > 2000) return null
  if (UNSAFE_HREF_CHARS.test(href)) return null
  return ALLOWED_HREF.test(href) ? href : null
}

/** True at a position where `_` may open or close emphasis — i.e. not mid-word. */
function isEmphasisBoundary(char: string | undefined): boolean {
  return char === undefined || /[\s"'(),.:;!?[\]{}]/.test(char)
}

function matchLink(text: string, start: number): { html: string; end: number } | null {
  const labelEnd = text.indexOf(']', start + 1)
  if (labelEnd < 0 || text[labelEnd + 1] !== '(') return null

  const urlEnd = text.indexOf(')', labelEnd + 2)
  if (urlEnd < 0) return null

  const label = renderInline(text.slice(start + 1, labelEnd))
  const href = safeHref(text.slice(labelEnd + 2, urlEnd))

  // A target we refuse still had readable words in front of it. Keeping the
  // label loses a link; dropping the whole match would lose a sentence.
  if (!href) return { html: label, end: urlEnd + 1 }

  return { html: `<a href="${escapeHtml(href)}">${label}</a>`, end: urlEnd + 1 }
}

/**
 * Inline spans: code, links, bold, italic.
 *
 * One left-to-right scan rather than a chain of `String.replace` calls. The
 * chain is the classic way to get this wrong: the second regex runs over markup
 * the first one produced, so an underscore inside a URL turns the href into an
 * `<em>` and the link breaks. Scanning once means generated tags are never
 * re-read as source.
 *
 * A delimiter with no partner is emitted as its literal character. That is the
 * entire degradation policy: a visible asterisk, never an unclosed tag.
 */
function renderInline(text: string): string {
  let out = ''
  let plain = ''
  let i = 0

  function flush(): void {
    if (plain.length > 0) {
      out += escapeHtml(plain)
      plain = ''
    }
  }

  while (i < text.length) {
    const char = text[i]

    if (char === '`') {
      const end = text.indexOf('`', i + 1)
      if (end > i + 1) {
        flush()
        // Code spans are terminal: nothing inside them is markup. That is what
        // makes it possible to write about `**` in an article.
        out += `<code>${escapeHtml(text.slice(i + 1, end))}</code>`
        i = end + 1
        continue
      }
    }

    if (char === '[') {
      const link = matchLink(text, i)
      if (link) {
        flush()
        out += link.html
        i = link.end
        continue
      }
    }

    if (char === '*' && text[i + 1] === '*') {
      const end = text.indexOf('**', i + 2)
      if (end > i + 2) {
        flush()
        // Each recursion works on a strictly shorter slice, so this terminates.
        out += `<strong>${renderInline(text.slice(i + 2, end))}</strong>`
        i = end + 2
        continue
      }
    }

    if (char === '*' || (char === '_' && isEmphasisBoundary(text[i - 1]))) {
      const end = text.indexOf(char, i + 1)
      // `snake_case` and `mix_master_final` must survive untouched, so `_` has
      // to close on a boundary too. `*` carries no such risk in German prose.
      if (end > i + 1 && (char === '*' || isEmphasisBoundary(text[end + 1]))) {
        flush()
        out += `<em>${renderInline(text.slice(i + 1, end))}</em>`
        i = end + 1
        continue
      }
    }

    plain += char
    i += 1
  }

  flush()
  return out
}

/** Lines that start a new block, and therefore close the paragraph above them. */
function opensBlock(line: string): boolean {
  const trimmed = line.trim()
  return (
    /^`{3,}/.test(trimmed) ||
    /^#{1,6}\s+/.test(trimmed) ||
    /^>\s?/.test(trimmed) ||
    /^[-*+]\s+/.test(trimmed) ||
    /^\d{1,9}[.)]\s+/.test(trimmed)
  )
}

function renderBlocks(lines: string[]): string {
  const out: string[] = []
  let i = 0

  while (i < lines.length) {
    const trimmed = lines[i].trim()

    if (trimmed === '') {
      i += 1
      continue
    }

    const fence = /^`{3,}\s*([A-Za-z0-9+#._-]*)\s*$/.exec(trimmed)
    if (fence) {
      const language = fence[1]
      const body: string[] = []
      i += 1
      while (i < lines.length && !/^`{3,}\s*$/.test(lines[i].trim())) {
        body.push(lines[i])
        i += 1
      }
      // An unclosed fence swallows the rest of the file as code rather than
      // opening a <pre> that never closes.
      if (i < lines.length) i += 1
      const attr = language ? ` class="language-${escapeHtml(language)}"` : ''
      out.push(`<pre><code${attr}>${escapeHtml(body.join('\n'))}</code></pre>`)
      continue
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed)
    if (heading) {
      // The page owns the <h1> — it is the front-matter title — so a body
      // heading can never be one, and `#` is read as the h2 it was meant to be.
      // Anything deeper than h3 is noise in a 1000-word article and would need
      // styling no page here provides, so it collapses to h3.
      const level = heading[1].length <= 2 ? 2 : 3
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`)
      i += 1
      continue
    }

    if (/^>\s?/.test(trimmed)) {
      const quoted: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoted.push(lines[i].replace(/^\s*>\s?/, ''))
        i += 1
      }
      // Recursing lets a quote hold paragraphs and lists. It terminates because
      // each level strips its own marker, so the content only ever shrinks.
      out.push(`<blockquote>${renderBlocks(quoted)}</blockquote>`)
      continue
    }

    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = []
      // Trimming each line flattens any indentation: nested lists are not
      // supported, and a flat list is a better failure than a mangled one.
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ''))
        i += 1
      }
      out.push(`<ul>${items.map((item) => `<li>${renderInline(item)}</li>`).join('')}</ul>`)
      continue
    }

    if (/^\d{1,9}[.)]\s+/.test(trimmed)) {
      // A list that starts at 3 was written that way deliberately; renumbering
      // it to 1 would silently contradict the prose above it.
      const start = Number.parseInt(trimmed, 10)
      const items: string[] = []
      while (i < lines.length && /^\s*\d{1,9}[.)]\s+/.test(lines[i])) {
        items.push(lines[i].trim().replace(/^\d{1,9}[.)]\s+/, ''))
        i += 1
      }
      const attr = Number.isFinite(start) && start > 1 ? ` start="${start}"` : ''
      out.push(`<ol${attr}>${items.map((item) => `<li>${renderInline(item)}</li>`).join('')}</ol>`)
      continue
    }

    const paragraph: string[] = []
    while (i < lines.length && lines[i].trim() !== '' && !opensBlock(lines[i])) {
      paragraph.push(lines[i].trim())
      i += 1
    }

    if (paragraph.length > 0) {
      // Soft-wrapped source lines join into one paragraph, so rewrapping a file
      // in an editor cannot change what the page renders.
      out.push(`<p>${renderInline(paragraph.join(' '))}</p>`)
    } else {
      // Unreachable given the branches above, but a block loop that can fail to
      // consume a line hangs the build instead of rendering it wrong.
      i += 1
    }
  }

  return out.join('\n')
}

/**
 * Markdown to escaped HTML.
 *
 * Not supported, and read as ordinary text: tables, nested lists, images,
 * footnotes, reference links, thematic breaks, raw HTML.
 */
export function renderMarkdown(markdown: string): string {
  const normalised = markdown.replace(/^﻿/, '').replace(/\r\n?/g, '\n')
  return renderBlocks(normalised.split('\n'))
}

/* -------------------------------------------------------------------------- */
/* Loading                                                                    */
/* -------------------------------------------------------------------------- */

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

function requireString(data: FrontMatter, key: string, file: string): string {
  const value = data[key]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new BlogContentError(file, `front matter field "${key}" is required`)
  }
  return value.trim()
}

function requireDate(data: FrontMatter, key: string, file: string): string {
  const value = requireString(data, key, file)
  if (!DATE_PATTERN.test(value)) {
    throw new BlogContentError(file, `"${key}" must be an ISO date (YYYY-MM-DD), got "${value}"`)
  }
  // Catches 2026-02-31 and 2026-13-01, which the pattern alone happily accepts.
  const parsed = new Date(`${value}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime()) || !parsed.toISOString().startsWith(value)) {
    throw new BlogContentError(file, `"${key}" is not a real date: "${value}"`)
  }
  return value
}

function countWords(markdown: string): number {
  return markdown.split(/\s+/).filter((word) => word.length > 0).length
}

function toPost(source: string, file: string): BlogPost {
  const { data, body } = parseFrontMatter(source)

  const slug = requireString(data, 'slug', file)
  if (!SLUG_PATTERN.test(slug)) {
    throw new BlogContentError(file, `"slug" must be lowercase words joined by hyphens, got "${slug}"`)
  }
  // The filename is what a person greps for. If it disagrees with the slug that
  // becomes the URL, one of the two is a typo and both are confusing later.
  if (`${slug}.md` !== file) {
    throw new BlogContentError(file, `"slug" is "${slug}", so the file must be named ${slug}.md`)
  }

  const date = requireDate(data, 'date', file)
  const updated = data.updated === undefined ? date : requireDate(data, 'updated', file)
  if (updated < date) {
    throw new BlogContentError(file, `"updated" (${updated}) is before "date" (${date})`)
  }

  const tags = Array.isArray(data.tags)
    ? data.tags.map((tag) => tag.trim().toLowerCase()).filter((tag) => tag.length > 0)
    : []

  return {
    slug,
    title: requireString(data, 'title', file),
    description: requireString(data, 'description', file),
    date,
    updated,
    publishedAt: `${date}T00:00:00.000Z`,
    updatedAt: `${updated}T00:00:00.000Z`,
    tags,
    author: requireString(data, 'author', file),
    draft: data.draft === true,
    readingMinutes: Math.max(1, Math.round(countWords(body) / WORDS_PER_MINUTE)),
    html: renderMarkdown(body),
  }
}

/**
 * Every article the current environment is allowed to show, newest first.
 *
 * `cache` scopes the directory read to a single render pass, so a page and its
 * `generateMetadata` do not walk the filesystem twice. It deliberately does not
 * cache beyond that: in development the founder edits a file and reloads, and a
 * process-lifetime cache would keep serving the previous draft.
 *
 * Drafts are dropped for production here — in the one function every caller
 * loads through — rather than at each call site. A caller that forgets the
 * filter is exactly how an unfinished article gets indexed.
 */
export const getAllPosts = cache(async (): Promise<BlogPost[]> => {
  let files: string[]
  try {
    files = (await readdir(CONTENT_DIR)).filter((name) => name.endsWith('.md'))
  } catch {
    // A missing content directory is an empty blog, not a broken deployment.
    return []
  }

  const posts = await Promise.all(
    files
      .sort()
      .map(async (file) => toPost(await readFile(path.join(CONTENT_DIR, file), 'utf8'), file)),
  )

  const visible = getEnv().isProduction ? posts.filter((post) => !post.draft) : posts

  return visible.sort((a, b) =>
    a.date === b.date ? a.slug.localeCompare(b.slug) : b.date.localeCompare(a.date),
  )
})

/** One article, or null when it does not exist or is a draft in production. */
export async function getPost(slug: string): Promise<BlogPost | null> {
  const posts = await getAllPosts()
  return posts.find((post) => post.slug === slug) ?? null
}

const BLOG_DATE_FORMAT = new Intl.DateTimeFormat('de-DE', {
  day: '2-digit',
  month: 'long',
  year: 'numeric',
  // These are calendar days, not moments. Formatting in the server's zone would
  // print 31 July for an article dated 1 August on any machine west of UTC.
  timeZone: 'UTC',
})

/** `2026-08-24` becomes `24. August 2026`. */
export function formatBlogDate(date: string): string {
  return BLOG_DATE_FORMAT.format(new Date(`${date}T00:00:00Z`))
}
