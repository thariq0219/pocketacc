import type { QueryClient } from '@tanstack/react-query'
import type { Membership, Profile } from '../../data/api/services'
import { db, getMeta, setMeta } from './db'

/**
 * What the app needs to open without a connection: the signed-in user's profile and
 * memberships, and a few small queries (permissions, branches, taxes, units, suppliers, business profile
 * and logo). Saved after each successful load, read back before the first render, and wiped
 * on sign-out. Sales are not kept here; the recent-sales copy (recentSales.ts) is wiped with it.
 */
const KEEP = new Set(['permissions', 'branches', 'taxes', 'units', 'business-profile', 'business-logo', 'suppliers'])
const PREFIX = 'q:'

interface SavedQuery {
  queryKey: unknown[]
  data: unknown
  updatedAt: number
}

/** Load saved queries into the client (marked with their original time, so they refetch when online). */
export async function hydrateQueries(qc: QueryClient) {
  const rows = await db.meta.where('key').startsWith(PREFIX).toArray()
  for (const row of rows) {
    const q = row.value as SavedQuery
    if (Array.isArray(q?.queryKey)) qc.setQueryData(q.queryKey, q.data, { updatedAt: q.updatedAt })
  }
}

/** Save the kept queries whenever they load successfully. Returns the unsubscribe function. */
export function persistQueries(qc: QueryClient): () => void {
  return qc.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success') return
    const { queryKey, state } = event.query
    if (!KEEP.has(String(queryKey[0])) || state.data === undefined) return
    const saved: SavedQuery = { queryKey: [...queryKey], data: state.data, updatedAt: state.dataUpdatedAt }
    void setMeta(PREFIX + JSON.stringify(queryKey), saved).catch(() => undefined)
  })
}

export interface SavedUser {
  profile: Profile | null
  memberships: Membership[]
}

const userKey = (userId: string) => `user:${userId}`
export const saveUser = (userId: string, u: SavedUser) => setMeta(userKey(userId), u).catch(() => undefined)
export const savedUser = (userId: string) => getMeta<SavedUser>(userKey(userId))

/**
 * Sign-out: remove the cached app data of this browser. The outbox and device are kept,
 * so unsynced sales are never lost; they sync when their cashier signs in again.
 */
export async function clearSavedData() {
  await db.meta.filter((r) => r.key.startsWith(PREFIX) || r.key.startsWith('user:') || r.key.startsWith('recent-')).delete()
  await db.docs.clear()
}
