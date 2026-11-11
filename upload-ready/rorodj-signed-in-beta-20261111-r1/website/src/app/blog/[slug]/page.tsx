import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import {
  JsonLd,
  SITE_NAME,
  absoluteUrl,
  breadcrumbJsonLd,
  type JsonLdNode,
  type JsonLdValue,
} from '@/components/seo/json-ld'
import { formatBlogDate, getAllPosts, getPost } from '@/lib/blog'

interface PageProps {
  params: Promise<{ slug: string }>
}

/**
 * The routes that exist, listed at build time.
 *
 * Worth being honest about what this buys today: the root layout resolves the
 * locale from a cookie, so every route in this app is rendered per request and
 * none of these pages is served from a prerendered file. What the list still
 * does is bound the route to the articles that actually exist and let a build
 * fail on a malformed front matter block rather than a visitor's request. If
 * the layout ever stops reading cookies, these pages become static with no
 * further change here.
 */
export async function generateStaticParams() {
  const posts = await getAllPosts()
  return posts.map((post) => ({ slug: post.slug }))
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params
  const post = await getPost(slug)

  // An unknown slug renders `notFound()` below; returning bare metadata keeps
  // this function from inventing a title for a page that will be a 404.
  if (!post) return {}

  const canonical = `/blog/${post.slug}`

  return {
    title: post.title,
    description: post.description,
    // Absolute URLs are composed from `metadataBase` in the root layout, so a
    // preview deployment canonicalises to itself rather than claiming to be
    // production.
    alternates: { canonical },
    openGraph: {
      type: 'article',
      url: canonical,
      siteName: SITE_NAME,
      locale: 'de_DE',
      // No `title`/`description` here on purpose — Next fills both from the
      // page's own metadata above, which is the convention the root layout
      // documents. Restating them would create a second place to update.
      publishedTime: post.publishedAt,
      modifiedTime: post.updatedAt,
      authors: [post.author],
      tags: post.tags,
    },
  }
}

/**
 * Rendered article body.
 *
 * The styling lives in arbitrary variants rather than a `prose` class because
 * this project has no typography plugin and `globals.css` is not this route's
 * to extend. Every colour is a token, so the article follows the theme switch
 * like everything else.
 */
const ARTICLE_PROSE = [
  '[&_p]:my-4',
  '[&_h2]:mt-10 [&_h2]:mb-3 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_h2]:text-[var(--text-primary)]',
  '[&_h3]:mt-8 [&_h3]:mb-2 [&_h3]:text-base [&_h3]:font-semibold [&_h3]:text-[var(--text-primary)]',
  '[&_ul]:my-4 [&_ul]:list-disc [&_ul]:pl-5',
  '[&_ol]:my-4 [&_ol]:list-decimal [&_ol]:pl-5',
  '[&_li]:my-1',
  '[&_a]:text-[var(--accent)] [&_a]:underline [&_a]:underline-offset-2',
  '[&_strong]:font-semibold [&_strong]:text-[var(--text-primary)]',
  '[&_blockquote]:my-6 [&_blockquote]:border-l-2 [&_blockquote]:border-[var(--accent)] [&_blockquote]:pl-4 [&_blockquote]:text-[var(--text-primary)]',
  '[&_code]:rounded [&_code]:bg-[var(--surface-inset)] [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.85em]',
  '[&_pre]:my-6 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-[var(--border-subtle)] [&_pre]:bg-[var(--surface-inset)] [&_pre]:p-4 [&_pre]:text-xs',
  '[&_pre_code]:bg-transparent [&_pre_code]:p-0',
].join(' ')

export default async function BlogArticlePage({ params }: PageProps) {
  const { slug } = await params
  const post = await getPost(slug)

  // Covers three cases with one branch: a slug that never existed, a file that
  // was deleted, and a draft in production. A draft must 404 rather than 403 —
  // an unfinished article is not a page anyone is being refused access to.
  if (!post) notFound()

  const url = absoluteUrl(`/blog/${post.slug}`)
  const organisationId = `${absoluteUrl('/')}#organization`

  // An article signed with the brand was written by the operator, not by a
  // person who happens to be called that. Typing it as a `Person` would be a
  // small false statement in the one place on the page that exists to state
  // facts a machine will act on.
  const author: JsonLdValue =
    post.author === SITE_NAME ? { '@id': organisationId } : { '@type': 'Person', name: post.author }

  const article: JsonLdNode = {
    // BlogPosting rather than the bare Article type: it is a subtype, so every
    // consumer that understands Article understands this, and it additionally
    // states that the page belongs to a blog rather than being a stray document.
    '@type': 'BlogPosting',
    '@id': `${url}#article`,
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
    headline: post.title,
    description: post.description,
    url,
    datePublished: post.publishedAt,
    dateModified: post.updatedAt,
    inLanguage: 'de-DE',
    author,
    // Must stay in step with `organizationNode()` in components/seo/json-ld.tsx,
    // which is what defines this `@id`.
    publisher: { '@id': organisationId },
    keywords: post.tags.length > 0 ? post.tags.join(', ') : undefined,
  }

  return (
    <main id="main" className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
      <p className="font-mono text-xs">
        <Link href="/blog" className="underline underline-offset-2" style={{ color: 'var(--text-muted)' }}>
          ← Blog
        </Link>
      </p>

      <article className="mt-6">
        <h1 className="feed-title shout">{post.title}</h1>

        <p
          className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs"
          style={{ color: 'var(--text-muted)' }}
        >
          <time dateTime={post.date}>{formatBlogDate(post.date)}</time>
          <span aria-hidden>·</span>
          <span>{post.readingMinutes} Min.</span>
          <span aria-hidden>·</span>
          <span>{post.author}</span>
          {post.draft && (
            <>
              <span aria-hidden>·</span>
              <span style={{ color: 'var(--accent)' }}>Entwurf</span>
            </>
          )}
        </p>

        {/* Only shown once the article has actually been revised. A "zuletzt
            aktualisiert" line that repeats the publication date is noise, and
            on a page about figures that change it is worse than noise — it
            trains the reader to ignore the one signal that matters. */}
        {post.updated !== post.date && (
          <p className="mt-1 font-mono text-xs" style={{ color: 'var(--text-muted)' }}>
            Aktualisiert am <time dateTime={post.updated}>{formatBlogDate(post.updated)}</time>
          </p>
        )}

        <p
          className="mt-6 border-l-2 pl-4 text-sm leading-relaxed"
          style={{ borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }}
        >
          {post.description}
        </p>

        <div
          className={`mt-8 text-sm leading-relaxed ${ARTICLE_PROSE}`}
          style={{ color: 'var(--text-secondary)' }}
          // The HTML comes from `renderMarkdown`, which escapes every character
          // of the source before building a tag. Nothing from the file reaches
          // the document as markup.
          dangerouslySetInnerHTML={{ __html: post.html }}
        />
      </article>

      {post.tags.length > 0 && (
        <p className="mt-10 font-mono text-xs" style={{ color: 'var(--text-muted)' }}>
          {post.tags.join(' · ')}
        </p>
      )}

      <p
        className="mt-10 border-t pt-6 text-sm leading-relaxed"
        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
      >
        Kürzere Antworten auf dieselben Fragen stehen in den{' '}
        <Link href="/faq" className="underline underline-offset-2">
          häufigen Fragen
        </Link>
        . Verbindlich sind{' '}
        <Link href="/agb" className="underline underline-offset-2">
          AGB
        </Link>{' '}
        und{' '}
        <Link href="/widerruf" className="underline underline-offset-2">
          Widerrufsbelehrung
        </Link>
        , nicht dieser Artikel.
      </p>

      <JsonLd
        data={[
          article,
          breadcrumbJsonLd([
            { name: SITE_NAME, path: '/' },
            { name: 'Blog', path: '/blog' },
            { name: post.title, path: `/blog/${post.slug}` },
          ]),
        ]}
      />
    </main>
  )
}
