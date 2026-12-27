import { isNetworkError } from '../../data/api/errors'
import { salesService, type SaleDetail, type SaleHeader } from '../../data/api/sales'
import { db, getMeta, setMeta, type CachedDoc } from './db'

/**
 * A read-only copy of the newest sales and credit notes the signed-in user may see (the server's
 * row security decides which), so a till can look up and reprint them offline. Kept per user and
 * wiped on sign-out. New sales are fetched every few minutes; the whole list is checked for
 * changes (voids, payments) every hour and whenever the connection returns.
 */
export const RECENT_SALES = 200
const NEW_EVERY_MS = 5 * 60_000
const FULL_EVERY_MS = 60 * 60_000
const CHUNK = 50

export interface RecentSalesInfo {
  synced_at: string
  full_at: string
  count: number
}

const infoKey = (businessId: string, userId: string) => `recent-sales:${businessId}:${userId}`
export const recentSalesInfo = (businessId: string, userId: string) => getMeta<RecentSalesInfo>(infoKey(businessId, userId))

/** What changes on the server copy of a finished sale. */
export const saleSig = (h: SaleHeader) => [h.status, h.amount_paid, h.balance_due, h.payment_status].join('|')

const owned = (businessId: string, userId: string) => db.docs.where('[business_id+user_id]').equals([businessId, userId])

/**
 * Update the copy. `full` re-reads the newest headers and refetches the ones that changed;
 * otherwise only sales newer than the newest copy are fetched.
 */
export async function refreshRecentSales(
  businessId: string,
  userId: string,
  full: boolean,
  now = Date.now(),
): Promise<RecentSalesInfo> {
  const have = await owned(businessId, userId).toArray()
  const byId = new Map(have.map((d) => [d.id, d]))
  const newest = have.reduce<string | undefined>((m, d) => (!m || d.created_at > m ? d.created_at : m), undefined)
  const headers = await salesService.recentSales(businessId, RECENT_SALES, full ? undefined : newest)
  const fetch = headers.filter((h) => byId.get(h.id)?.sig !== saleSig(h)).map((h) => h.id)

  const details: SaleDetail[] = []
  for (let i = 0; i < fetch.length; i += CHUNK) details.push(...(await salesService.saleDetails(fetch.slice(i, i + CHUNK))))
  const fresh: CachedDoc[] = details.map((d) => ({
    key: `${userId}:${d.header.id}`,
    business_id: businessId,
    user_id: userId,
    kind: 'sale',
    id: d.header.id,
    created_at: d.header.created_at,
    sig: saleSig(d.header),
    detail: d,
  }))

  // Keep the newest RECENT_SALES; a full check also drops sales the server no longer shows.
  const listed = new Set(headers.map((h) => h.id))
  const merged = new Map<string, CachedDoc>()
  for (const d of have) if (!full || listed.has(d.id)) merged.set(d.id, d)
  for (const d of fresh) merged.set(d.id, d)
  const keep = [...merged.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, RECENT_SALES)
  const keepKeys = new Set(keep.map((d) => d.key))

  const at = new Date(now).toISOString()
  const prev = await recentSalesInfo(businessId, userId)
  const info: RecentSalesInfo = { synced_at: at, full_at: full || !prev ? at : prev.full_at, count: keep.length }
  await db.transaction('rw', db.docs, db.meta, async () => {
    await db.docs.bulkDelete(have.filter((d) => !keepKeys.has(d.key)).map((d) => d.key))
    await db.docs.bulkPut(fresh.filter((d) => keepKeys.has(d.key)))
    await setMeta(infoKey(businessId, userId), info)
  })
  return info
}

/** Refresh when due: `force` (connection back, or the person asked) always does a full check. */
export async function maybeRefreshRecentSales(businessId: string, userId: string, force = false, now = Date.now()) {
  const info = await recentSalesInfo(businessId, userId)
  const full = force || !info || now - Date.parse(info.full_at) >= FULL_EVERY_MS
  if (!full && now - Date.parse(info.synced_at) < NEW_EVERY_MS) return info
  return refreshRecentSales(businessId, userId, full, now)
}

/** Offline list with the same filters as the Sales page (dates are business dates, YYYY-MM-DD). */
export async function cachedSales(
  businessId: string,
  userId: string,
  f: { from?: string; to?: string; query?: string } = {},
): Promise<SaleHeader[]> {
  const q = (f.query ?? '').toLowerCase()
  return (await owned(businessId, userId).toArray())
    .map((d) => d.detail.header)
    .filter(
      (h) =>
        (!f.from || h.business_date >= f.from) &&
        (!f.to || h.business_date <= f.to) &&
        (!q || h.invoice_number.toLowerCase().includes(q)),
    )
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
}

export async function cachedSale(userId: string, id: string): Promise<SaleDetail | undefined> {
  return (await db.docs.get(`${userId}:${id}`))?.detail
}

/**
 * Load from the server; with no connection, use this device's copy instead (`offline` true).
 * Other errors, and a missing copy, are thrown as before.
 */
export async function orOfflineCopy<T>(
  online: () => Promise<T>,
  copy: () => Promise<T | undefined>,
): Promise<{ data: T; offline: boolean }> {
  try {
    return { data: await online(), offline: false }
  } catch (e) {
    if (!isNetworkError(e) && navigator.onLine) throw e
    const c = await copy()
    if (c === undefined) throw e
    return { data: c, offline: true }
  }
}
