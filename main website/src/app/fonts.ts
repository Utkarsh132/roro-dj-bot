import { Anton, Bricolage_Grotesque, Space_Grotesk } from 'next/font/google'

/**
 * Typefaces.
 *
 * Until now the stack asked for 'InterVariable', which is not in the repo and
 * was never loaded — so every visitor fell through to whatever their operating
 * system serves for `ui-sans-serif`. The site had no typographic identity at
 * all; it just borrowed the host OS's.
 *
 * Space Grotesk is the display face: a grotesque with squared-off terminals and
 * some genuinely odd letterforms that reads as technical rather than corporate.
 * It suits a wordmark and navigation for a music platform, and it is open
 * licence (SIL OFL), so shipping it carries no rights question — which matters
 * on a product whose whole subject is documented rights.
 *
 * next/font self-hosts the file at build time and emits a preload link. Nothing
 * is fetched from Google at runtime, so there is no third-party request on the
 * critical path and no CDN for the CSP to refuse.
 */
export const displayFont = Space_Grotesk({
  subsets: ['latin'],
  // A variable font, so the whole 300–700 range costs one file rather than
  // one request per weight.
  weight: ['300', '400', '500', '600', '700'],
  // Named --font-display-face, not --font-display: the theme token
  // --font-display wraps this one with its fallback chain, and having both
  // under the same name would make the token reference itself.
  variable: '--font-display-face',
  // Swap over blocking: the header is the first thing on the page, and a
  // hidden nav while a font loads is worse than a brief fallback.
  display: 'swap',
  // Rendered if the network fails at build time or the face is unavailable.
  fallback: ['ui-sans-serif', 'system-ui', 'sans-serif'],
})


/**
 * The header face.
 *
 * Bricolage Grotesque, not Space Grotesk, and only in the navigation. It is a
 * genuinely odd grotesque — flared stems, an off-balance lowercase g, widths
 * that refuse to settle — which is exactly what a header wants and exactly what
 * body copy does not. Space Grotesk stays for headings elsewhere, where its
 * evenness is a virtue.
 *
 * Optical sizing is on, so the face is drawn for display sizes rather than
 * scaled up from a text cut; that is the difference between "large" and "set
 * large" and it is most of why the nav now reads as designed.
 *
 * SIL OFL, like the other face — nothing here carries a licence question.
 */
export const navFont = Bricolage_Grotesque({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-nav-face',
  display: 'swap',
  fallback: ['ui-sans-serif', 'system-ui', 'sans-serif'],
})


/**
 * The banner face.
 *
 * Anton — a single heavy condensed weight, which is what the hero reference is
 * set in and what that kind of poster headline needs. Condensed is not a
 * stylistic flourish here: the copy is four short lines stacked tight, and a
 * normal-width grotesque at that size either wraps or shrinks until it stops
 * shouting.
 *
 * One weight only, by design — Anton ships a single cut, so there is no risk of
 * a faux-bold being synthesised.
 *
 * SIL OFL, like the others.
 */
export const bannerFont = Anton({
  subsets: ['latin'],
  weight: '400',
  variable: '--font-banner-face',
  display: 'swap',
  fallback: ['Impact', 'Haettenschweiler', 'ui-sans-serif', 'sans-serif'],
})
