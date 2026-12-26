import { Money } from './money'

/** Shift a YYYY-MM-DD date by whole days (UTC arithmetic, so no DST surprises). */
export function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** Whole-percent change from `previous` to `current`; null when there is no positive base. */
export function percentChange(current: string, previous: string): number | null {
  const base = Money.of(previous)
  if (base.isZero() || base.isNegative()) return null
  return Math.round(Number(Money.of(current).minus(base).times(100).dividedBy(previous).toString()))
}

/** Bar height as a whole percent of the largest value (0 for empty days, at least 2 so a sale stays visible). */
export function barHeight(value: string, max: string): number {
  const m = Money.of(max)
  const v = Money.of(value)
  if (m.compare(0) <= 0 || v.compare(0) <= 0) return 0
  return Math.max(2, Math.round(Number(v.times(100).dividedBy(max).toString())))
}

/** Largest of a list of decimal strings ("0.000" for an empty list). */
export function maxAmount(values: string[]): string {
  return values.reduce((m, v) => (Money.of(v).compare(m) > 0 ? Money.of(v) : m), Money.zero()).toString()
}

/** Today on this device as YYYY-MM-DD (statement "to" default). */
export function localToday(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}
