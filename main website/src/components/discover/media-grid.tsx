import Link from 'next/link'
import { Images } from 'lucide-react'

/**
 * The visual grid behind search and explore.
 *
 * Modelled on what Instagram and Facebook do with the same problem: when there
 * is no query yet, a search page that shows an empty box asks the visitor to
 * already know what they want. A grid of what other people are making answers
 * a different, easier question — "what is here?" — and is the surface someone
 * can actually spend time in.
 *
 * Two details do most of the work:
 *
 *  - Every seventh tile is double-width and double-height. A uniform grid
 *    reads as a spreadsheet and the eye slides off it; the irregular beat is
 *    what makes the page scan as a collage. Seven is prime against a 3-column
 *    layout, so the large tiles never line up into a column of their own.
 *  - Tiles are square and the image is cropped to fill. Letterboxing mixed
 *    aspect ratios leaves ragged gaps that make the grid look broken rather
 *    than deliberate.
 *
 * Every item here has already passed the visibility predicate in
 * `discoverMedia` — this component renders what it is given and makes no
 * authorisation decision of its own.
 */

export interface MediaGridItem {
  postId: string
  url: string
  authorHandle: string
  authorName: string
  caption: string
  mediaCount: number
}

export function MediaGrid({ items }: { items: MediaGridItem[] }) {
  if (items.length === 0) return null

  return (
    <ul className="grid grid-cols-3 gap-[3px] sm:gap-1">
      {items.map((item, index) => {
        // Zero-indexed, so this is the 7th, 14th, 21st… tile.
        const feature = index % 7 === 6
        return (
          <li
            key={item.postId}
            className={feature ? 'col-span-2 row-span-2' : undefined}
          >
            <Link
              href={`/feed/${item.postId}`}
              className="group relative block aspect-square overflow-hidden"
              style={{ backgroundColor: 'var(--surface-inset)' }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- served through our own asset route, already sized */}
              <img
                src={item.url}
                // The caption is the only honest description available. When a
                // post is media-only, an empty alt is correct: inventing one
                // would put words in the author's mouth for a screen reader.
                alt={item.caption}
                className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                loading="lazy"
              />

              {item.mediaCount > 1 && (
                <span
                  className="absolute top-2 right-2 flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                  style={{ backgroundColor: 'rgb(0 0 0 / 0.55)', color: '#fff' }}
                  aria-label={`${item.mediaCount} images`}
                >
                  <Images className="size-3" />
                  {item.mediaCount}
                </span>
              )}

              {/* Author on hover, and always readable on touch where there is
                  no hover — hence the gradient rather than a hidden layer. */}
              <span
                className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end p-2 pt-6 text-[11px] font-semibold opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                style={{
                  background: 'linear-gradient(to top, rgb(0 0 0 / 0.72), transparent)',
                  color: '#fff',
                }}
              >
                @{item.authorHandle}
              </span>
            </Link>
          </li>
        )
      })}
    </ul>
  )
}
