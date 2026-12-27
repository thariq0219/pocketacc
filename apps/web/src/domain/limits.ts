/** Subscription limits the PocketAcc admin can change (admin_set_limits). */
export type LimitKey = 'users' | 'branches' | 'devices'
export const LIMIT_KEYS: LimitKey[] = ['users', 'branches', 'devices']
export const LIMIT_MAX: Record<LimitKey, number> = { users: 500, branches: 100, devices: 500 }

export interface LimitChange {
  key: LimitKey
  from: number | null
  to: number
  /** In use right now. */
  used: number
  lowered: boolean
  /** The new limit is below what is already in use (nothing is removed; nothing more can be added). */
  belowUse: boolean
}

/** A whole number within the allowed range, or null. */
export function parseLimit(key: LimitKey, text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null
  const n = Number(text.trim())
  return n >= 1 && n <= LIMIT_MAX[key] ? n : null
}

/** The limits that change, in display order. */
export function limitChanges(
  current: Record<LimitKey, number | null>,
  next: Record<LimitKey, number>,
  used: Record<LimitKey, number>,
): LimitChange[] {
  return LIMIT_KEYS.filter((k) => next[k] !== current[k]).map((k) => ({
    key: k,
    from: current[k],
    to: next[k],
    used: used[k],
    lowered: current[k] !== null && next[k] < current[k]!,
    belowUse: next[k] < used[k],
  }))
}
