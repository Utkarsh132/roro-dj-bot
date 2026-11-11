import type { Metadata } from 'next'
import Link from 'next/link'
import {
  JsonLd,
  SITE_NAME,
  absoluteUrl,
  breadcrumbJsonLd,
  type JsonLdNode,
} from '@/components/seo/json-ld'
import { formatBlogDate, getAllPosts } from '@/lib/blog'

export const metadata: Metadata = {
  // The <h1> says "Blog" because that is what the nav promises and what the
  // page is. The title tag says what the blog is *about*, because that is the
  // string a search result shows and the only one a crawler weighs. They are
  // allowed to differ; what they must not do is contradict each other.
  title: 'Blog — GEMA, Steuern und Lizenzen beim Beatverkauf',
  description:
    'Was beim Verkaufen von Beats und Musikdienstleistungen in Deutschland tatsächlich hakt: ' +
    'GEMA, Umsatzsteuer, Meldepflicht, Lizenzen. Kein Rechtsrat, nur Praxis.',
  alternates: { canonical: '/blog' },
}

/**
 * Article index.
 *
 * The list is the whole page. No categories, no pagination, no sidebar: with a
 * handful of articles those are furniture around an empty room, and each one is
 * another URL a crawler has to spend budget on. They get added when the count
 * makes them necessary, not before.
 *
 * Drafts are filtered inside `getAllPosts`, not here — see the note there about
 * why the filter lives in one place.
 */
export default async function BlogPage() {
  const posts = await getAllPosts()

  const blogNode: JsonLdNode = {
    '@type': 'Blog',
    '@id': `${absoluteUrl('/blog')}#blog`,
    name: `${SITE_NAME} Blog`,
    url: absoluteUrl('/blog'),
    description:
      'Artikel zu GEMA, Umsatzsteuer, Meldepflicht und Lizenzen beim Verkauf von Musikarbeit in Deutschland.',
    inLanguage: 'de-DE',
    // The Organization node itself is emitted once in the root layout; naming
    // its `@id` here points at that node instead of restating it and risking
    // two descriptions of the same entity.
    publisher: { '@id': `${absoluteUrl('/')}#organization` },
    blogPost: posts.map((post) => ({
      '@type': 'BlogPosting',
      '@id': `${absoluteUrl(`/blog/${post.slug}`)}#article`,
      headline: post.title,
      description: post.description,
      url: absoluteUrl(`/blog/${post.slug}`),
      datePublished: post.publishedAt,
      dateModified: post.updatedAt,
      author: { '@type': 'Person', name: post.author },
    })),
  }

  return (
    <main id="main" className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
      <h1 className="feed-title shout">Blog</h1>

      <p
        className="mt-4 max-w-2xl text-sm leading-relaxed"
        style={{ color: 'var(--text-secondary)' }}
      >
        Die Fragen, an denen der Verkauf in Deutschland tatsächlich hängen bleibt — GEMA,
        Umsatzsteuer, Meldepflicht, Lizenzen. Ausführlicher als die{' '}
        <Link href="/faq" className="underline underline-offset-2">
          häufigen Fragen
        </Link>
        , und mit Paragrafen, damit du nachlesen kannst. Kein Rechtsrat, nur Praxis.
      </p>

      {posts.length === 0 ? (
        <p className="mt-10 text-sm" style={{ color: 'var(--text-muted)' }}>
          Noch keine Artikel.
        </p>
      ) : (
        <ul className="mt-10 flex flex-col">
          {posts.map((post) => (
            <li
              key={post.slug}
              className="border-t py-6 last:border-b"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <article>
                <p
                  className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {/* A machine-readable date next to the human one, so the
                      listing does not depend on a crawler parsing German. */}
                  <time dateTime={post.date}>{formatBlogDate(post.date)}</time>
                  <span aria-hidden>·</span>
                  <span>{post.readingMinutes} Min.</span>
                  {post.draft && (
                    <>
                      <span aria-hidden>·</span>
                      {/* Only ever reachable in development: production never
                          loads drafts at all. */}
                      <span style={{ color: 'var(--accent)' }}>Entwurf</span>
                    </>
                  )}
                </p>

                <h2 className="mt-2 text-xl font-semibold tracking-tight">
                  <Link
                    href={`/blog/${post.slug}`}
                    className="underline-offset-4 hover:underline"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {post.title}
                  </Link>
                </h2>

                <p className="mt-2 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  {post.description}
                </p>

                {post.tags.length > 0 && (
                  <p className="mt-3 font-mono text-xs" style={{ color: 'var(--text-muted)' }}>
                    {post.tags.join(' · ')}
                  </p>
                )}
              </article>
            </li>
          ))}
        </ul>
      )}

      <JsonLd
        data={[
          blogNode,
          breadcrumbJsonLd([
            { name: SITE_NAME, path: '/' },
            { name: 'Blog', path: '/blog' },
          ]),
        ]}
      />
    </main>
  )
}
