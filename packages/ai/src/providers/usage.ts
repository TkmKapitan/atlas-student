/**
 * Token counts from a server's usage block.
 *
 * A missing count means the server does not report usage (many local ones do not) and counts
 * as zero. A value that is present but not a finite non-negative number is a lie, not a zero:
 * it is passed on as NaN so the budget governor counts it as the budget spent and fails
 * closed. Coercing it to zero here would meter a hostile reply as a free call; leaving the
 * raw value would make every later budget comparison NaN — and every NaN comparison false,
 * which silently disables the daily and monthly caps.
 */
export function tokenCount(value: unknown): number {
  if (value === undefined) return 0;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : NaN;
}
