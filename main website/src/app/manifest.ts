import type { MetadataRoute } from 'next'

/**
 * Web app manifest.
 *
 * This is what makes RORO installable: added to a home screen it opens
 * full-screen with its own icon and no browser chrome, which on iOS is the
 * difference between a bookmark and something that reads as an app.
 *
 * Deliberately not a wrapper around a native shell. Everything the site can do
 * — signing in, browsing, messaging, uploading — already works here, and
 * duplicating fifty pages in Swift to reach the same place is months of work
 * for a result Apple would reject as a thin wrapper anyway unless it added
 * genuinely native behaviour.
 *
 * `display: standalone` rather than fullscreen: fullscreen hides the status
 * bar, so the time and battery disappear, which people read as the app having
 * broken rather than as a design choice.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'RORO music',
    short_name: 'RORO',
    description:
      'Beats, Mixing, Features und Studiozeit — mit klaren Lizenzen und Preisen in Euro.',
    start_url: '/',
    display: 'standalone',
    orientation: 'portrait',
    // Matches --surface-base in the dark theme, which is now the default: a
    // splash screen in the wrong colour flashes white before the app paints.
    background_color: '#0b0b0d',
    theme_color: '#000000',
    categories: ['music', 'shopping', 'social'],
    lang: 'de',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      // `maskable` lets Android crop to its own shape without clipping the mark.
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    shortcuts: [
      { name: 'Feed', url: '/feed' },
      { name: 'Beats', url: '/beats' },
      { name: 'Suche', url: '/search' },
    ],
  }
}
