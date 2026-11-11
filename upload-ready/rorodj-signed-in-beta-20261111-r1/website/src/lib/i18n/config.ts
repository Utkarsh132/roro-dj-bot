/**
 * Locales.
 *
 * RORO is a Berlin platform, so German is not a nice-to-have — a producer in
 * Neukölln should not have to read an English marketplace to sell a beat.
 *
 * The locale lives in a cookie rather than in the URL. A `/de/...` prefix is
 * better for search engines, but it would mean moving all forty-odd routes
 * under `app/[locale]/`, and every internal `href` in the codebase would have
 * to learn about locales or silently drop the visitor back into English. The
 * cookie gets the feature working across the whole site without that churn.
 * The trade is real and worth stating: search engines index one language.
 */

export const LOCALES = ['en', 'de', 'tr'] as const
export type Locale = (typeof LOCALES)[number]

export const DEFAULT_LOCALE: Locale = 'en'
export const LOCALE_COOKIE = 'roro_locale'

export const LOCALE_LABELS: Record<Locale, string> = {
  en: 'English',
  de: 'Deutsch',
  // Endonym, like the other two. A language list that names languages in the
  // reader's *current* language is useless to the person looking for theirs.
  tr: 'Türkçe',
}

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value)
}

/**
 * Pick a locale from an Accept-Language header.
 *
 * Used only when there is no cookie yet. Quality values are honoured, and the
 * base language is matched so `de-AT` and `de-CH` both land on German rather
 * than falling through to English on an exact-match miss.
 */
export function negotiateLocale(acceptLanguage: string | null): Locale {
  if (!acceptLanguage) return DEFAULT_LOCALE

  const ranked = acceptLanguage
    .split(',')
    .map((part) => {
      const [tag, ...params] = part.trim().split(';')
      const quality = params
        .map((param) => param.trim())
        .find((param) => param.startsWith('q='))
      return { tag: tag.trim().toLowerCase(), q: quality ? Number(quality.slice(2)) : 1 }
    })
    .filter((entry) => entry.tag.length > 0 && Number.isFinite(entry.q))
    .sort((a, b) => b.q - a.q)

  for (const { tag } of ranked) {
    const base = tag.split('-')[0]
    if (isLocale(base)) return base
  }
  return DEFAULT_LOCALE
}
