import 'server-only'
import { getEnv } from '@/lib/env'
import { imprintDetails } from '@/lib/legal'

/**
 * Structured data (JSON-LD).
 *
 * Search engines cannot read a marketplace's intent from its markup: a price in
 * a `<span>` is a number, a price in an `Offer` is a price. Everything in this
 * file exists to state facts the page already shows, in a form a crawler can
 * act on.
 *
 * Two rules govern every helper here, and both are stricter than the schema.org
 * spec requires:
 *
 *   1. **Only assert what the site actually does.** Structured data is read by
 *      machines and by competitors, and in Germany a false statement about the
 *      offering is a § 5 UWG problem whether it sits in a heading or in a
 *      script tag. There is deliberately no `aggregateRating`, no `reviewCount`
 *      and no `interactionStatistic` anywhere below — RORO has no review corpus,
 *      and inventing one is exactly the thing that gets marketplaces abgemahnt.
 *   2. **Server-controlled data only.** This module is `server-only`, so it
 *      cannot be pulled into a client bundle, and the serialiser below escapes
 *      the payload rather than trusting callers to hand it clean strings.
 *
 * Every string that faces a search result is German: the market is Germany, and
 * the brand is written `RORO Musik`, never the bare word on its own — `rororo`
 * is Rowohlt's paperback imprint and owns that query outright.
 */

const SCHEMA_CONTEXT = 'https://schema.org'

/** The brand as it should appear in a search result. Never the bare word. */
export const SITE_NAME = 'RORO Musik'

/**
 * What the site is, in one sentence, in German.
 *
 * Held here rather than inline in the layout so the meta description and the
 * `Organization` description cannot drift apart and describe two products.
 * Each clause is a feature that exists today: licence tiers with explicit
 * limits (`LicenceOption`), a GEMA status collected at enrolment and shown on
 * every storefront, and prices in euro. Nothing about invoices — the tax
 * treatment is not finished (see `tax-service.ts`) and advertising a Rechnung
 * the product does not yet issue would be a claim, not a description.
 */
export const SITE_DESCRIPTION =
  'Marktplatz für Beats, Mixing, Features und Studiozeit. Lizenzstufen im Klartext, ' +
  'sichtbarer GEMA-Status, Preise in Euro.'

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

/** Anything JSON can carry. `undefined` is dropped by `JSON.stringify`. */
export type JsonLdValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonLdValue[]
  | { readonly [key: string]: JsonLdValue | undefined }

/**
 * One node of a JSON-LD graph.
 *
 * `@type` is the only required key because it is the only one every consumer
 * looks at first. The index signature is intentionally permissive: schema.org
 * has thousands of properties and typing them would mean vendoring a copy of
 * the vocabulary that goes stale the first time Google changes a requirement.
 */
export interface JsonLdNode {
  '@type': string | readonly string[]
  '@id'?: string
  [key: string]: JsonLdValue | undefined
}

/* -------------------------------------------------------------------------- */
/* Rendering                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Characters that let a JSON payload escape its `<script>` element.
 *
 * `</script>` inside a string would close the block and everything after it
 * would be parsed as markup; `&` is included because an HTML entity is another
 * route to the same `<`. The line separators are legacy JS hazards rather than
 * HTML ones, but they cost nothing to neutralise and have broken enough
 * hand-rolled serialisers to be worth the two entries.
 *
 * Their `\uXXXX` forms are semantically identical JSON, so a parser sees the
 * same document either way. Nothing in this file should ever carry visitor
 * input — but a helper that is only safe when its callers are careful stops
 * being safe the first time someone is not.
 */
const HTML_UNSAFE = /[<>&\u2028\u2029]/g

const HTML_ESCAPES: Record<string, string> = {
  '<': '\\u003c',
  '>': '\\u003e',
  '&': '\\u0026',
  '\u2028': '\\u2028',
  '\u2029': '\\u2029',
}

function serialise(payload: unknown): string {
  return JSON.stringify(payload).replace(HTML_UNSAFE, (char) => HTML_ESCAPES[char] ?? char)
}

export interface JsonLdProps {
  /** A single node, or several to be emitted as one `@graph`. */
  data: JsonLdNode | JsonLdNode[]
}

/**
 * Render structured data into the document.
 *
 * Several nodes become one `@graph` rather than several script tags: nodes in a
 * shared graph can reference each other by `@id`, which is how the WebSite below
 * says "my publisher is that Organization" instead of repeating it.
 */
export function JsonLd({ data }: JsonLdProps) {
  const payload = Array.isArray(data)
    ? { '@context': SCHEMA_CONTEXT, '@graph': data }
    : { '@context': SCHEMA_CONTEXT, ...data }

  return (
    <script
      type="application/ld+json"
      // The payload is built from server-side constants and escaped above.
      dangerouslySetInnerHTML={{ __html: serialise(payload) }}
    />
  )
}

/* -------------------------------------------------------------------------- */
/* URLs                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Absolute URL for a site-relative path.
 *
 * JSON-LD has no equivalent of `metadataBase` — every URL in a graph has to be
 * absolute or it resolves against whatever the crawler last saw. `APP_URL` is
 * already normalised without a trailing slash by the env loader, so a plain
 * concatenation is enough and avoids `new URL()` quietly discarding a base path.
 */
export function absoluteUrl(path = '/'): string {
  const { appUrl } = getEnv()
  return path.startsWith('/') ? `${appUrl}${path}` : `${appUrl}/${path}`
}

/** Stable graph identities, so nodes on different pages refer to one entity. */
const ORGANIZATION_ID = () => `${absoluteUrl('/')}#organization`
const WEBSITE_ID = () => `${absoluteUrl('/')}#website`

/* -------------------------------------------------------------------------- */
/* Site-wide nodes                                                            */
/* -------------------------------------------------------------------------- */

/**
 * The operator.
 *
 * Legal name, contact and VAT ID come from the same environment variables the
 * Impressum reads, so the graph and the § 5 DDG page can never disagree — and
 * when the operator has not filled them in, those properties are simply absent
 * rather than filled with something plausible. There is no `sameAs`: linking
 * social profiles is only useful if they are verified to be ours, and none are
 * recorded anywhere in this repository.
 */
export function organizationNode(): JsonLdNode {
  const imprint = imprintDetails()

  return {
    '@type': 'Organization',
    '@id': ORGANIZATION_ID(),
    name: SITE_NAME,
    legalName: imprint.legalName ?? undefined,
    url: absoluteUrl('/'),
    description: SITE_DESCRIPTION,
    // The wordmark is the right asset for a knowledge-panel logo, which has no
    // aspect-ratio expectation — unlike a share image, which wants 1200×630 and
    // which this project does not have yet.
    logo: {
      '@type': 'ImageObject',
      url: absoluteUrl('/brand/roro-logo.png'),
      width: 480,
      height: 171,
    },
    email: imprint.email ?? undefined,
    telephone: imprint.phone ?? undefined,
    address: imprint.address ?? undefined,
    vatID: imprint.vatId ?? undefined,
  }
}

/**
 * The site, and how to search it.
 *
 * The `SearchAction` target has to be a URL a crawler can actually fetch, so it
 * mirrors `/search` exactly as `app/search/page.tsx` reads it: the query lives
 * in `q`, and the `type` facet is left off because omitting it means "all".
 *
 * `inLanguage` lists German first and English second because both dictionaries
 * ship (`src/lib/i18n/dictionaries`), and German is the market. There are no
 * `hreflang` alternates anywhere in this codebase for a reason worth repeating:
 * the locale lives in a cookie, not the URL, so the two languages share one
 * address and there is no second URL to point an alternate at.
 */
export function websiteNode(): JsonLdNode {
  return {
    '@type': 'WebSite',
    '@id': WEBSITE_ID(),
    name: SITE_NAME,
    url: absoluteUrl('/'),
    description: SITE_DESCRIPTION,
    inLanguage: ['de-DE', 'en'],
    publisher: { '@id': ORGANIZATION_ID() },
    potentialAction: {
      '@type': 'SearchAction',
      target: {
        '@type': 'EntryPoint',
        urlTemplate: `${absoluteUrl('/search')}?q={search_term_string}`,
      },
      // Not camelCase by mistake — schema.org spells this property with a hyphen.
      'query-input': 'required name=search_term_string',
    },
  }
}

/**
 * Organization + WebSite, mounted once in the root layout.
 *
 * Both belong on every page rather than only the home page: a crawler that
 * enters the site on a beat page should still be able to resolve who publishes
 * it and how to search the catalogue.
 */
export function SiteJsonLd() {
  return <JsonLd data={[organizationNode(), websiteNode()]} />
}

/* -------------------------------------------------------------------------- */
/* Page-level helpers                                                         */
/* -------------------------------------------------------------------------- */

export interface BreadcrumbItem {
  name: string
  /** Site-relative path, e.g. `/beats/midnight-drive`. */
  path: string
}

/**
 * A breadcrumb trail.
 *
 * Google renders this in place of the raw URL in a result, which is the whole
 * point: `RORO Musik › Beats › Drill` reads better than a slug. The trail must
 * match the links actually on the page — a breadcrumb that describes a path the
 * visitor cannot see is the definition of a mismatch between markup and page.
 *
 * The final item keeps its `item` URL. It is optional in Google's spec, but a
 * self-referencing last crumb is valid and saves every caller a special case.
 */
export function breadcrumbJsonLd(items: readonly BreadcrumbItem[]): JsonLdNode {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      item: absoluteUrl(item.path),
    })),
  }
}

export interface FaqEntry {
  question: string
  answer: string
}

/**
 * A question-and-answer block.
 *
 * Worth setting expectations: since 2023 Google shows FAQ rich results only for
 * government and health sites, so this will not put an accordion in the SERP for
 * RORO. It still earns its place — it is how a crawler and an answer engine
 * learn that the page answers "muss ich als GEMA-Mitglied Beats anders
 * verkaufen?" — but nobody should ship it expecting stars.
 *
 * `answer` is plain text, not HTML: the markup and the visible answer have to
 * say the same thing, and a caller passing markup here would be describing a
 * page that renders something else.
 */
export function faqJsonLd(entries: readonly FaqEntry[]): JsonLdNode {
  return {
    '@type': 'FAQPage',
    mainEntity: entries.map((entry) => ({
      '@type': 'Question',
      name: entry.question,
      acceptedAnswer: { '@type': 'Answer', text: entry.answer },
    })),
  }
}

export interface BeatLicenceOffer {
  /** The tier's name as the page shows it, e.g. `Exklusiv`. */
  name: string
  /** Integer minor units, matching `lib/money` — never a float. */
  priceMinor: number
  /** ISO-4217, as stored on the licence row. */
  currency: string
  /** Deep link to this tier, when the page has one. Defaults to the beat page. */
  path?: string | null
  /**
   * `false` for an exclusive licence that has already sold. Defaults to `true`,
   * because a non-exclusive digital licence never runs out.
   */
  available?: boolean
}

export interface BeatProductInput {
  title: string
  /** Track slug — the `/beats/[slug]` segment. */
  slug: string
  description?: string | null
  /** Artwork URL. Absolute, or site-relative starting with `/`. */
  imageUrl?: string | null
  producer: { displayName: string; handle: string }
  genre?: string | null
  bpm?: number | null
  durationSeconds?: number | null
  /**
   * The producer's declaration for this specific work. Left `undefined` when
   * nothing has been declared — "not stated" and "not registered" are different
   * facts and the page is careful to keep them apart, so this is too.
   */
  gemaRegistered?: boolean | null
  /** Every purchasable tier. An empty ladder produces a node with no offers. */
  licences: readonly BeatLicenceOffer[]
}

/**
 * Every supported currency in `lib/money` uses a two-digit minor unit, so the
 * conversion is a fixed divisor. schema.org wants a bare decimal — `29.00`,
 * never a localised `29,00 €` — because the currency travels in its own
 * property and a formatted string would be parsed as garbage.
 */
function schemaPrice(amountMinor: number): string {
  return (amountMinor / 100).toFixed(2)
}

/** ISO-8601 duration. Beats are minutes long, so hours never come up. */
function isoDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  return `PT${Math.floor(total / 60)}M${total % 60}S`
}

function offerNode(beatUrl: string, licence: BeatLicenceOffer): JsonLdNode {
  return {
    '@type': 'Offer',
    name: licence.name,
    price: schemaPrice(licence.priceMinor),
    priceCurrency: licence.currency,
    url: licence.path ? absoluteUrl(licence.path) : beatUrl,
    availability:
      licence.available === false ? 'https://schema.org/SoldOut' : 'https://schema.org/InStock',
  }
}

/**
 * A beat, as a product with a licence ladder.
 *
 * Typed as both `Product` and `MusicRecording`: the commercial half is what
 * makes it eligible for a product result, and the musical half is where `genre`,
 * `duration` and `byArtist` actually belong. Multi-typing is valid JSON-LD and
 * both major crawlers handle it — the alternative is describing a beat as a
 * generic product with its musical facts stuffed into free text.
 *
 * A ladder of tiers becomes an `AggregateOffer` so a result can show "ab 29 €"
 * rather than picking one tier arbitrarily. A single tier stays a plain `Offer`,
 * because an aggregate over one row misrepresents a fixed price as a range.
 *
 * Note what is absent: no rating, no sales count, no "beliebt". Those are the
 * properties that would need real data behind them, and until there is, they are
 * a § 5 UWG risk rather than an SEO win.
 */
export function beatProductJsonLd(beat: BeatProductInput): JsonLdNode {
  const url = absoluteUrl(`/beats/${beat.slug}`)
  const offers = beat.licences.map((licence) => offerNode(url, licence))

  // A ladder prices one work, so its rows share a currency in practice. Reading
  // it from the first row rather than assuming EUR keeps this honest if that
  // ever changes, and the range is computed only over rows that match — a
  // low/high spanning two currencies would be a meaningless number.
  const currency = beat.licences[0]?.currency
  const comparable = beat.licences.filter((licence) => licence.currency === currency)
  const prices = comparable.map((licence) => licence.priceMinor)

  const properties: JsonLdNode[] = []
  if (typeof beat.bpm === 'number') {
    properties.push({ '@type': 'PropertyValue', name: 'BPM', value: beat.bpm })
  }
  if (typeof beat.gemaRegistered === 'boolean') {
    properties.push({
      '@type': 'PropertyValue',
      name: 'GEMA',
      value: beat.gemaRegistered ? 'bei der GEMA angemeldet' : 'nicht bei der GEMA angemeldet',
    })
  }

  return {
    '@type': ['Product', 'MusicRecording'],
    '@id': `${url}#beat`,
    name: beat.title,
    url,
    sku: beat.slug,
    description: beat.description ?? undefined,
    image: beat.imageUrl ? absoluteUrl(beat.imageUrl) : undefined,
    genre: beat.genre ?? undefined,
    duration:
      typeof beat.durationSeconds === 'number' ? isoDuration(beat.durationSeconds) : undefined,
    byArtist: {
      '@type': 'Person',
      name: beat.producer.displayName,
      url: absoluteUrl(`/u/${beat.producer.handle}`),
    },
    additionalProperty: properties.length > 0 ? properties : undefined,
    offers:
      offers.length === 0
        ? undefined
        : offers.length === 1
          ? offers[0]
          : {
              '@type': 'AggregateOffer',
              priceCurrency: currency,
              lowPrice: schemaPrice(Math.min(...prices)),
              highPrice: schemaPrice(Math.max(...prices)),
              offerCount: offers.length,
              offers,
            },
  }
}
