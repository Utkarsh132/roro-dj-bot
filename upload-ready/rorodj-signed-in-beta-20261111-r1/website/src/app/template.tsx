/**
 * Route transition — deliberately none.
 *
 * This used to play a gate on every navigation: two panels parted and the
 * content rose beneath them, over 520ms. It was removed on request because it
 * read as the site reloading rather than as a transition — every internal link
 * looked like a page refresh, which on a marketplace makes the whole thing feel
 * slower than it is.
 *
 * The file is kept as a pass-through rather than deleted so the behaviour is
 * documented where someone would go looking for it, and so restoring it is a
 * revert of one file. The gate's CSS (`.gate-panel`, `.gate-seam`,
 * `.page-enter`) is still in globals.css and is now unused.
 *
 * Note this stays a client component only if it needs to be — it does not, so
 * it renders on the server and costs nothing.
 */
export default function Template({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
