/**
 * The RORO wordmark.
 *
 * The supplied logo is a raster of gold script lettering. Rather than placing
 * it as a picture, it is used as a CSS **mask**: the browser keeps the shape
 * from the file's alpha channel and takes the colour from `background`. That is
 * what lets the mark be re-lit — chrome, iridescence, a travelling highlight,
 * stones set into it — without a second asset, and what lets it ride the site's
 * living palette instead of sitting in fixed gold on a page whose colour never
 * stops moving.
 *
 * The mark is built as stacked masked layers rather than one background,
 * because the effects have to composite: metal underneath, colour as a tint on
 * top of it, then a highlight, then the stones. Flattening them into a single
 * gradient would mean the iridescence replaced the chrome instead of colouring
 * it, and polished metal picks its surroundings up — it does not become them.
 *
 * If the file is missing the mask has nothing to cut, so the element would be
 * an invisible box. `MaskedWordmark` is therefore only rendered when the asset
 * is known to exist; otherwise the type-set fallback below is used, which is
 * what the header showed before and is a perfectly good mark on its own.
 */

export const LOGO_PATH = '/brand/roro-logo.png'

const MASK = {
  WebkitMaskImage: `url(${LOGO_PATH})`,
  maskImage: `url(${LOGO_PATH})`,
  WebkitMaskRepeat: 'no-repeat',
  maskRepeat: 'no-repeat',
  WebkitMaskSize: 'contain',
  maskSize: 'contain',
  WebkitMaskPosition: 'left center',
  maskPosition: 'left center',
} as const

/**
 * Where the stones sit.
 *
 * Hand-placed along the script's strokes as fractions of the box, not scattered
 * randomly: a random spread puts most of them in the empty space between
 * letterforms, where they read as dust on the screen rather than as stones set
 * into metal. These follow the two R bowls, the O counters, and the tail
 * sweeping underneath.
 *
 * The delays are deliberately not multiples of one another. Evenly spaced ones
 * make a row of lights blink in sequence, which reads as a fairground sign
 * instead of as jewellery catching the light as it moves.
 */
const STONES = [
  { x: 7, y: 42, s: 7, d: '-0.2s' },
  { x: 13, y: 66, s: 5, d: '-1.7s' },
  { x: 19, y: 30, s: 8, d: '-0.9s' },
  { x: 24, y: 55, s: 5, d: '-2.4s' },
  { x: 30, y: 38, s: 6, d: '-1.1s' },
  { x: 36, y: 70, s: 5, d: '-3.1s' },
  { x: 42, y: 33, s: 7, d: '-0.5s' },
  { x: 48, y: 58, s: 5, d: '-2.0s' },
  { x: 54, y: 40, s: 6, d: '-1.4s' },
  { x: 60, y: 66, s: 5, d: '-2.8s' },
  { x: 66, y: 35, s: 8, d: '-0.7s' },
  { x: 72, y: 60, s: 5, d: '-1.9s' },
  { x: 78, y: 44, s: 6, d: '-3.4s' },
  { x: 84, y: 72, s: 5, d: '-1.2s' },
  { x: 89, y: 37, s: 7, d: '-2.6s' },
  { x: 94, y: 55, s: 5, d: '-0.4s' },
]

export function MaskedWordmark({ className }: { className?: string }) {
  return (
    <span
      className={`wordmark-iced ${className ?? ''}`}
      role="img"
      aria-label="RORO music"
      style={{ display: 'inline-block', position: 'relative', aspectRatio: '720 / 257' }}
    >
      {/* The metal. */}
      <span className="wordmark-chrome" style={MASK} />
      {/* Colour, tinting the chrome rather than replacing it. */}
      <span className="wordmark-iris" style={MASK} />
      {/* The travelling highlight. */}
      <span className="wordmark-gleam" style={MASK} />
      {/* The stones, masked as a group so a sparkle can never appear floating
          in the gap between two letters. */}
      <span className="wordmark-stones" style={MASK} aria-hidden>
        {STONES.map((stone) => (
          <span
            key={`${stone.x}-${stone.y}`}
            className="wordmark-stone"
            style={{
              left: `${stone.x}%`,
              top: `${stone.y}%`,
              width: stone.s,
              height: stone.s,
              animationDelay: stone.d,
            }}
          />
        ))}
      </span>
    </span>
  )
}

/**
 * Type-set fallback.
 *
 * RORO carries the weight and "music" sits beneath it. The split
 * colour falls between the two syllables, which is what makes the name read as
 * ro-ro rather than as four letters.
 */
export function TextWordmark() {
  return (
    <>
      <span
        className="font-display block text-[1.7rem] leading-none font-bold tracking-[-0.06em]"
        style={{ color: 'var(--text-primary)' }}
      >
        RO<span style={{ color: 'var(--accent)' }}>RO</span>
      </span>
      <span
        className="font-nav mt-1 block text-[9px] font-semibold tracking-[0.34em] uppercase opacity-75 transition-opacity group-hover:opacity-100"
        style={{ color: 'var(--text-muted)' }}
      >
        music
      </span>
    </>
  )
}
