/** When to warn an owner, and how many days a subscription has left. Mirrors app.subscription_state. */
export const WARN_DAYS = 14
const DAY = 86_400_000

/** Whole days from now until `iso` (0 on the last day, negative once past). */
export function daysLeft(iso: string, now = Date.now()): number {
  return Math.ceil((new Date(iso).getTime() - now) / DAY)
}

export type SubscriptionNotice =
  { kind: 'ending'; trial: boolean; ends: string; days: number } | { kind: 'grace'; readOnlyAt: string; days: number }

/**
 * The banner for a business's own members: ending soon (within WARN_DAYS), or past its end and in
 * the grace days before it turns read-only. Nothing when there is time left or it is already
 * read-only (that has its own banner).
 */
export function subscriptionNotice(
  sub: { status: string; ends_at: string; grace_days: number } | null,
  now = Date.now(),
): SubscriptionNotice | null {
  if (!sub || (sub.status !== 'trial' && sub.status !== 'active')) return null
  const ends = new Date(sub.ends_at).getTime()
  if (now <= ends) {
    const days = daysLeft(sub.ends_at, now)
    return days <= WARN_DAYS ? { kind: 'ending', trial: sub.status === 'trial', ends: sub.ends_at, days } : null
  }
  const readOnlyAt = new Date(ends + sub.grace_days * DAY).toISOString()
  if (now > ends + sub.grace_days * DAY) return null
  return { kind: 'grace', readOnlyAt, days: daysLeft(readOnlyAt, now) }
}
