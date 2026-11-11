/**
 * Slow colour fields behind the feed.
 *
 * Three blurred blobs on long, offset loops. Purely decorative and fixed behind
 * the content at a negative z-index, so it never intercepts a pointer event and
 * never affects layout. CSS-only, so the reduced-motion block switches it off
 * without this component knowing anything about it.
 */
export function Aurora() {
  return (
    <div className="aurora" aria-hidden>
      <span
        className="aurora-blob"
        style={{
          top: '-6%',
          left: '-8%',
          width: '46vw',
          height: '46vw',
          background: 'var(--accent)',
          opacity: 0.28,
        }}
      />
      <span
        className="aurora-blob"
        style={{
          top: '24%',
          right: '-12%',
          width: '40vw',
          height: '40vw',
          background: 'var(--secondary)',
          opacity: 0.26,
          animationDelay: '-9s',
          animationDuration: '32s',
        }}
      />
      <span
        className="aurora-blob"
        style={{
          bottom: '-14%',
          left: '18%',
          width: '38vw',
          height: '38vw',
          background: 'var(--color-danger-500)',
          opacity: 0.16,
          animationDelay: '-18s',
          animationDuration: '38s',
        }}
      />
    </div>
  )
}
