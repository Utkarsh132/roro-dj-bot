/**
 * Publishing constants shared by the server engine and the browser.
 *
 * Deliberately free of `server-only` so the marketing page can show the same
 * fee the distribution engine actually charges. A hard-coded 15% in the copy
 * and a `PUBLISHING_FEE_BPS` in the service is exactly the pair that drifts,
 * and the first person to notice is a producer holding a statement that
 * disagrees with the website.
 */

/** RORO's publishing administration fee: 15%, in basis points. */
export const PUBLISHING_FEE_BPS = 1_500

/** Shares are basis points, so 100% is exactly 10000 and never 99.99. */
export const TOTAL_PUBLISHING_SHARE_BPS = 10_000
