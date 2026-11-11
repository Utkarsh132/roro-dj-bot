/**
 * Royalty statement periods.
 *
 * A publishing network labels a statement `Q3-2026`; a `Payout` needs a real
 * start and end. This turns one into the other.
 *
 * Ranges are half-open — start inclusive, end exclusive — because that is what
 * the overlap check in `payout-service` assumes (`periodStart < end AND
 * periodEnd > start`). An inclusive end would make Q3 and Q4 overlap on a
 * single instant, and two adjacent quarters would refuse each other.
 *
 * Everything is UTC. A quarter boundary that moves with the server's timezone
 * would put the same statement in different quarters depending on where it was
 * processed.
 */

export interface RoyaltyPeriod {
  start: Date
  /** Exclusive. */
  end: Date
  /** Normalised label, e.g. `Q3-2026`. */
  label: string
}

const QUARTER_FIRST = /^Q([1-4])[-/ ]?(\d{4})$/i
const YEAR_FIRST = /^(\d{4})[-/ ]?Q([1-4])$/i
const YEAR_MONTH = /^(\d{4})[-/](0[1-9]|1[0-2])$/
const YEAR_ONLY = /^(\d{4})$/

function utc(year: number, monthIndex: number): Date {
  return new Date(Date.UTC(year, monthIndex, 1, 0, 0, 0, 0))
}

function quarter(year: number, quarterNumber: number): RoyaltyPeriod {
  const startMonth = (quarterNumber - 1) * 3
  return {
    start: utc(year, startMonth),
    end: utc(year, startMonth + 3),
    label: `Q${quarterNumber}-${year}`,
  }
}

/**
 * Parse a statement period label.
 *
 * Returns null rather than throwing or guessing. A caller that cannot place a
 * statement in time must stop and say so: inventing a range would attach real
 * money to the wrong quarter, and the wrong quarter is what the overlap check
 * and every later reconciliation key off.
 */
export function parseRoyaltyPeriod(input: string): RoyaltyPeriod | null {
  const value = input.trim()

  const quarterFirst = QUARTER_FIRST.exec(value)
  if (quarterFirst) return quarter(Number(quarterFirst[2]), Number(quarterFirst[1]))

  const yearFirst = YEAR_FIRST.exec(value)
  if (yearFirst) return quarter(Number(yearFirst[1]), Number(yearFirst[2]))

  const yearMonth = YEAR_MONTH.exec(value)
  if (yearMonth) {
    const year = Number(yearMonth[1])
    const monthIndex = Number(yearMonth[2]) - 1
    return {
      start: utc(year, monthIndex),
      end: utc(year, monthIndex + 1),
      label: `${year}-${yearMonth[2]}`,
    }
  }

  const yearOnly = YEAR_ONLY.exec(value)
  if (yearOnly) {
    const year = Number(yearOnly[1])
    return { start: utc(year, 0), end: utc(year + 1, 0), label: String(year) }
  }

  return null
}
