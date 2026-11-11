/**
 * A band of oversized outlined type sliding past.
 *
 * Poster-wall furniture, not information: it is aria-hidden, so the repetition
 * never reaches a screen reader as forty words of noise.
 */
export function MarqueeBand({
  words,
  accentEvery = 3,
}: {
  words: string[]
  accentEvery?: number
}) {
  return (
    <div className="band marquee-mask -mx-4 my-16 py-6 sm:-mx-6" aria-hidden>
      <div className="marquee-track gap-8">
        {/* Duplicated once so the -50% translate loops without a seam. */}
        {[...words, ...words].map((word, index) => (
          <span
            key={`${word}-${index}`}
            className={index % accentEvery === 0 ? 'band-text band-text-solid' : 'band-text'}
          >
            {word}
            <span className="mx-8 opacity-30">✳</span>
          </span>
        ))}
      </div>
    </div>
  )
}
