import Link from 'next/link'
import { toSegments } from '@/lib/rich-text'

/**
 * Render a post body with hashtags, mentions and links made clickable.
 *
 * Builds React elements from parsed segments rather than producing HTML, so a
 * post body can never inject markup no matter what someone types. Links are
 * http(s) only — the parser refuses javascript: and data: — and carry
 * noreferrer, since these point at destinations we do not control.
 */
export function RichBody({ text, className }: { text: string | null; className?: string }) {
  if (!text) return null

  return (
    <p className={className} style={{ color: 'var(--text-primary)' }}>
      {toSegments(text).map((segment, index) => {
        switch (segment.kind) {
          case 'hashtag':
            return (
              <Link
                key={index}
                href={`/tags/${encodeURIComponent(segment.tag)}`}
                className="hover:underline"
                style={{ color: 'var(--accent)' }}
              >
                {segment.value}
              </Link>
            )
          case 'mention':
            return (
              <Link
                key={index}
                href={`/u/${segment.handle}`}
                className="font-medium hover:underline"
                style={{ color: 'var(--secondary)' }}
              >
                {segment.value}
              </Link>
            )
          case 'link':
            return (
              <a
                key={index}
                href={segment.href}
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
                style={{ color: 'var(--accent)' }}
              >
                {segment.value}
              </a>
            )
          default:
            return <span key={index}>{segment.value}</span>
        }
      })}
    </p>
  )
}
