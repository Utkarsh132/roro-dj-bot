/**
 * Decorative backdrop.
 *
 * Soft colour fields with a set of generated shapes floating over them —
 * speaker cones, waveforms, cassette reels, chords, discs. It exists to stop
 * large pages reading as a white void, and to let the wider palette actually
 * appear somewhere instead of living only in the token file.
 *
 * Every shape is drawn here as SVG geometry. Nothing is fetched, nothing is a
 * bitmap, and no artwork is borrowed from anywhere — which also means the whole
 * layer costs a few kilobytes of markup and scales to any viewport without a
 * second asset.
 *
 * It is `aria-hidden` and `pointer-events-none`: it conveys nothing and must
 * never intercept a click. Motion is CSS-only and disabled wholesale under
 * `prefers-reduced-motion`, so it cannot become a problem for anyone sensitive
 * to it.
 */

type Variant = 'page' | 'hero'

/** Positions are fixed rather than random so the layout is stable between
 *  renders — a backdrop that reshuffled on every navigation would read as a
 *  glitch, and server and client markup would disagree. */
const BLOBS = [
  { cx: '12%', cy: '18%', size: 460, colour: 'var(--joy-1)', delay: '0s' },
  { cx: '82%', cy: '10%', size: 380, colour: 'var(--joy-8)', delay: '-6s' },
  { cx: '68%', cy: '62%', size: 520, colour: 'var(--joy-6)', delay: '-12s' },
  { cx: '22%', cy: '78%', size: 420, colour: 'var(--joy-5)', delay: '-3s' },
  { cx: '48%', cy: '35%', size: 340, colour: 'var(--joy-2)', delay: '-9s' },
]

const SHAPES = [
  { kind: 'cone', x: '8%', y: '26%', s: 78, r: -12, c: 'var(--joy-1)', d: '0s' },
  { kind: 'wave', x: '74%', y: '18%', s: 104, r: 6, c: 'var(--joy-8)', d: '-2.5s' },
  { kind: 'reel', x: '86%', y: '54%', s: 72, r: 14, c: 'var(--joy-3)', d: '-5s' },
  { kind: 'disc', x: '16%', y: '66%', s: 84, r: -8, c: 'var(--joy-9)', d: '-7.5s' },
  { kind: 'chord', x: '58%', y: '78%', s: 92, r: 10, c: 'var(--joy-6)', d: '-1.5s' },
  { kind: 'star', x: '38%', y: '12%', s: 54, r: 0, c: 'var(--joy-5)', d: '-4s' },
  { kind: 'wave', x: '30%', y: '46%', s: 76, r: -6, c: 'var(--joy-2)', d: '-6.5s' },
  { kind: 'disc', x: '92%', y: '30%', s: 58, r: 0, c: 'var(--joy-4)', d: '-8.5s' },
]

function Shape({ kind, size, colour }: { kind: string; size: number; colour: string }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 100 100',
    fill: 'none',
    stroke: colour,
    strokeWidth: 3,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  }

  switch (kind) {
    case 'cone':
      return (
        <svg {...common}>
          <circle cx="50" cy="50" r="34" />
          <circle cx="50" cy="50" r="20" />
          <circle cx="50" cy="50" r="7" fill={colour} stroke="none" />
        </svg>
      )
    case 'wave':
      return (
        <svg {...common}>
          {/* A bar meter rather than a literal waveform — reads as level at a
              glance and stays legible when scaled down. */}
          {[14, 30, 46, 62, 78].map((x, i) => {
            const h = [30, 56, 74, 44, 22][i]
            return <line key={x} x1={x} y1={50 - h / 2} x2={x} y2={50 + h / 2} />
          })}
        </svg>
      )
    case 'reel':
      return (
        <svg {...common}>
          <circle cx="50" cy="50" r="32" />
          <circle cx="50" cy="50" r="11" />
          {[0, 60, 120, 180, 240, 300].map((a) => (
            <line
              key={a}
              x1={50 + 13 * Math.cos((a * Math.PI) / 180)}
              y1={50 + 13 * Math.sin((a * Math.PI) / 180)}
              x2={50 + 29 * Math.cos((a * Math.PI) / 180)}
              y2={50 + 29 * Math.sin((a * Math.PI) / 180)}
            />
          ))}
        </svg>
      )
    case 'disc':
      return (
        <svg {...common}>
          <circle cx="50" cy="50" r="34" />
          <circle cx="50" cy="50" r="24" strokeDasharray="4 7" />
          <circle cx="50" cy="50" r="6" fill={colour} stroke="none" />
        </svg>
      )
    case 'chord':
      return (
        <svg {...common}>
          <circle cx="30" cy="70" r="12" fill={colour} stroke="none" opacity="0.85" />
          <circle cx="70" cy="58" r="12" fill={colour} stroke="none" opacity="0.85" />
          <line x1="42" y1="70" x2="42" y2="26" />
          <line x1="82" y1="58" x2="82" y2="18" />
          <path d="M42 26 L82 18" />
        </svg>
      )
    default:
      return (
        <svg {...common}>
          <path d="M50 14 L60 40 L88 44 L67 62 L73 90 L50 75 L27 90 L33 62 L12 44 L40 40 Z" />
        </svg>
      )
  }
}

export function Backdrop({ variant = 'page' }: { variant?: Variant }) {
  const intensity = variant === 'hero' ? 1 : 0.62

  return (
    <div
      aria-hidden
      // Fixed rather than absolute: this is mounted once at the layout root and
      // stays put while the page scrolls, so long pages keep their colour all
      // the way down instead of scrolling off a plain background.
      className="pointer-events-none fixed inset-0 -z-10 overflow-hidden"
      style={{ contain: 'paint' }}
    >
      {/* Colour fields. Blurred hard so they read as light in the room rather
          than as circles someone forgot to remove. */}
      {BLOBS.map((blob) => (
        <span
          key={`${blob.cx}-${blob.cy}`}
          className="backdrop-blob absolute rounded-full"
          style={{
            left: blob.cx,
            top: blob.cy,
            width: blob.size,
            height: blob.size,
            marginLeft: -blob.size / 2,
            marginTop: -blob.size / 2,
            background: `radial-gradient(circle at 50% 50%, ${blob.colour}, transparent 68%)`,
            // Light mode needs more: these colours sit on a near-white page,
            // where the same alpha that reads clearly on near-black all but
            // disappears. The token is redefined per theme in globals.css.
            opacity: `calc(var(--backdrop-blob-alpha) * ${intensity})`,
            filter: 'blur(58px)',
            animationDelay: blob.delay,
          }}
        />
      ))}

      {SHAPES.map((shape, index) => (
        <span
          key={`${shape.kind}-${index}`}
          className="backdrop-shape absolute"
          style={{
            left: shape.x,
            top: shape.y,
            opacity: `calc(var(--backdrop-shape-alpha) * ${intensity})`,
            transform: `rotate(${shape.r}deg)`,
            animationDelay: shape.d,
          }}
        >
          <Shape kind={shape.kind} size={shape.s} colour={shape.c} />
        </span>
      ))}
    </div>
  )
}
