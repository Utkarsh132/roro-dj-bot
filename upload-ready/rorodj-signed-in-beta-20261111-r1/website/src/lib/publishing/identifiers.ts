/**
 * Music industry identifiers: ISWC and ISRC.
 *
 * These two get conflated constantly, and conflating them is the single most
 * expensive mistake available in a royalty system:
 *
 *   * **ISWC** identifies a **work** — the composition. `T-302.193.854-2`.
 *     Composition royalties are paid against this.
 *   * **ISRC** identifies a **recording** — one master. `DEA872400122`.
 *     Master royalties are paid against this.
 *
 * One beat licensed to fifty artists produces fifty ISRCs and exactly one
 * ISWC. Keying composition money off an ISRC therefore works perfectly in
 * testing, where each work has one recording, and starts paying the wrong
 * people the moment a producer sells the same beat twice.
 *
 * Both are stored normalised — punctuation stripped, uppercased — because the
 * network sends them punctuated one quarter and bare the next, and two spellings
 * of one identifier means a work that cannot be found.
 */

// ---------------------------------------------------------------------------
// ISWC
// ---------------------------------------------------------------------------

/** `T` followed by ten digits: nine identifying digits and a check digit. */
const ISWC_NORMALISED = /^T\d{10}$/

/**
 * Strip formatting from an ISWC.
 *
 * `T-302.193.854-2`, `T 302193854 2` and `T3021938542` are the same identifier
 * written three ways, and all three arrive in real statements.
 */
export function normaliseIswc(input: string | null | undefined): string | null {
  if (!input) return null
  const cleaned = input.toUpperCase().replace(/[^A-Z0-9]/g, '')
  return ISWC_NORMALISED.test(cleaned) ? cleaned : null
}

/**
 * The ISWC check digit — **advisory, not a gate.**
 *
 * Modulus 10 over weights 1..9 applied to the nine identifying digits, seeded
 * with 1. It catches the common transposition, which is worth surfacing to
 * someone typing an identifier into a form.
 *
 * It is deliberately not what `iswcSchema` accepts on, and the asymmetry is the
 * reason: a false negative here refuses a producer's real ISWC and blocks them
 * from registering at all, while a false positive merely means a statement line
 * fails to match later — and an unmatched line holds its money rather than
 * losing it. Given the algorithm is reconstructed from the specification rather
 * than verified against a society's own validator, the failure that costs less
 * is the one to prefer. Use it to warn, not to reject.
 */
export function isValidIswc(input: string | null | undefined): boolean {
  const normalised = normaliseIswc(input)
  if (!normalised) return false

  const digits = normalised.slice(1)
  let sum = 1 // The standard seeds the sum with 1.
  for (let index = 0; index < 9; index += 1) {
    sum += (index + 1) * Number(digits[index])
  }
  return (10 - (sum % 10)) % 10 === Number(digits[9])
}

/** Render for display: `T-302.193.854-2`. Storage stays normalised. */
export function formatIswc(input: string | null | undefined): string | null {
  const normalised = normaliseIswc(input)
  if (!normalised) return null
  const digits = normalised.slice(1)
  return `T-${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits[9]}`
}

// ---------------------------------------------------------------------------
// ISRC
// ---------------------------------------------------------------------------

/**
 * Two-letter country, three-character alphanumeric registrant, two-digit year,
 * five-digit designation. `DE-A87-24-00122` → `DEA872400122`.
 */
const ISRC_NORMALISED = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/

export function normaliseIsrc(input: string | null | undefined): string | null {
  if (!input) return null
  const cleaned = input.toUpperCase().replace(/[^A-Z0-9]/g, '')
  return ISRC_NORMALISED.test(cleaned) ? cleaned : null
}

export function isValidIsrc(input: string | null | undefined): boolean {
  return normaliseIsrc(input) !== null
}

/** Render for display: `DE-A87-24-00122`. */
export function formatIsrc(input: string | null | undefined): string | null {
  const normalised = normaliseIsrc(input)
  if (!normalised) return null
  return `${normalised.slice(0, 2)}-${normalised.slice(2, 5)}-${normalised.slice(5, 7)}-${normalised.slice(7)}`
}
