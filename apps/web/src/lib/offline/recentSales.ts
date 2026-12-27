import { isNetworkError } from '../../data/api/errors'
import { purchasingService, type PurchaseHeader, type PurchaseLine } from '../../data/api/purchasing'
import { salesService, type ProformaHeader, type ProformaItem, type SaleDetail, type SaleHeader } from '../../data/api/sales'
import { db, getMeta, setMeta, type CachedDoc, type DocKind } from './db'

/**
 * Read-only copies of the newest documents the signed-in user may see (the server's row security
 * decides which), so a device can look them up and reprint them offline: sales and credit notes,
 * proformas and stock purchases. Kept per user and wiped on sign-out. New documents are fetched
 * every few minutes; the whole list is checked for changes (voids, payments, edits) every hour and
 * whenever the connection returns.
 */
export const RECENT_SALES = 200
export const RECENT_OTHER = 100
const NEW_EVERY_MS = 5 * 60_000
const FULL_EVERY_MS = 60 * 60_000
const CHUNK = 50

export type ProformaDetail = { header: ProformaHeader; items: ProformaItem[] }
export type PurchaseDetail = { header: PurchaseHeader; lines: PurchaseLine[] }
interface Detail {
  sale: SaleDetail
  proforma: ProformaDetail
  purchase: PurchaseDetail
}
type Header = { id: string; created_at: string }

interface KindDef {
  limit: number
  headers: (businessId: string, limit: number, after?: string) => Promise<Header[]>
  details: (ids: string[]) => Promise<{ header: Header }[]>
  sig: (h: Header) => string
}

/** What changes on the server copy of a finished sale. */
export const saleSig = (h: SaleHeader) => [h.status, h.amount_paid, h.balance_due, h.payment_status].join('|')
const versionSig = (h: Header) => {
  const v = h as unknown as { status: string; version: number }
  return `${v.status}|${v.version}`
}

const KINDS: Record<DocKind, KindDef> = {
  sale: {
    limit: RECENT_SALES,
    headers: (b, l, a) => salesService.recentSales(b, l, a),
    details: (ids) => salesService.saleDetails(ids),
    sig: (h) => saleSig(h as SaleHeader),
  },
  proforma: {
    limit: RECENT_OTHER,
    headers: (b, l, a) => salesService.recentProformas(b, l, a),
    details: (ids) => salesService.proformaDetails(ids),
    sig: versionSig,
  },
  purchase: {
    limit: RECENT_OTHER,
    headers: (b, l, a) => purchasingService.recentPurchases(b, l, a),
    details: (ids) => purchasingService.purchaseDetails(ids),
    sig: versionSig,
  },
}
export const DOC_KINDS = Object.keys(KINDS) as DocKind[]

export interface RecentDocsInfo {
  synced_at: string
  full_at: string
  count: number
}
export type RecentSalesInfo = RecentDocsInfo

const infoKey = (kind: DocKind, businessId: string, userId: string) =>
  kind === 'sale' ? `recent-sales:${businessId}:${userId}` : `recent-${kind}:${businessId}:${userId}`
export const recentDocsInfo = (kind: DocKind, businessId: string, userId: string) =>
  getMeta<RecentDocsInfo>(infoKey(kind, businessId, userId))
export const recentSalesInfo = (businessId: string, userId: string) => recentDocsInfo('sale', businessId, userId)

async function owned(kind: DocKind, businessId: string, userId: string): Promise<CachedDoc[]> {
  const rows = await db.docs.where('[business_id+user_id]').equals([businessId, userId]).toArray()
  return rows.filter((d) => d.kind === kind)
}

/**
 * Update one kind's copy. `full` re-reads the newest headers and refetches the ones that changed;
 * otherwise only documents newer than the newest copy are fetched.
 */
export async function refreshDocs(
  kind: DocKind,
  businessId: string,
  userId: string,
  full: boolean,
  now = Date.now(),
): Promise<RecentDocsInfo> {
  const def = KINDS[kind]
  const have = await owned(kind, businessId, userId)
  const byId = new Map(have.map((d) => [d.id, d]))
  const newest = have.reduce<string | undefined>((m, d) => (!m || d.created_at > m ? d.created_at : m), undefined)
  const headers = await def.headers(businessId, def.limit, full ? undefined : newest)
  const fetch = headers.filter((h) => byId.get(h.id)?.sig !== def.sig(h)).map((h) => h.id)

  const details: { header: Header }[] = []
  for (let i = 0; i < fetch.length; i += CHUNK) details.push(...(await def.details(fetch.slice(i, i + CHUNK))))
  const fresh: CachedDoc[] = details.map((d) => ({
    key: `${userId}:${d.header.id}`,
    business_id: businessId,
    user_id: userId,
    kind,
    id: d.header.id,
    created_at: d.header.created_at,
    sig: def.sig(d.header),
    detail: d as CachedDoc['detail'],
  }))

  // Keep the newest `limit`; a full check also drops documents the server no longer lists.
  const listed = new Set(headers.map((h) => h.id))
  const merged = new Map<string, CachedDoc>()
  for (const d of have) if (!full || listed.has(d.id)) merged.set(d.id, d)
  for (const d of fresh) merged.set(d.id, d)
  const keep = [...merged.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, def.limit)
  const keepKeys = new Set(keep.map((d) => d.key))

  const at = new Date(now).toISOString()
  const prev = await recentDocsInfo(kind, businessId, userId)
  const info: RecentDocsInfo = { synced_at: at, full_at: full || !prev ? at : prev.full_at, count: keep.length }
  await db.transaction('rw', db.docs, db.meta, async () => {
    await db.docs.bulkDelete(have.filter((d) => !keepKeys.has(d.key)).map((d) => d.key))
    await db.docs.bulkPut(fresh.filter((d) => keepKeys.has(d.key)))
    await setMeta(infoKey(kind, businessId, userId), info)
  })
  return info
}

export const refreshRecentSales = (businessId: string, userId: string, full: boolean, now = Date.now()) =>
  refreshDocs('sale', businessId, userId, full, now)

/** Refresh one kind when due: `force` (connection back, or the person asked) always does a full check. */
export async function maybeRefreshDocs(kind: DocKind, businessId: string, userId: string, force = false, now = Date.now()) {
  const info = await recentDocsInfo(kind, businessId, userId)
  const full = force || !info || now - Date.parse(info.full_at) >= FULL_EVERY_MS
  if (!full && now - Date.parse(info.synced_at) < NEW_EVERY_MS) return info
  return refreshDocs(kind, businessId, userId, full, now)
}

export const maybeRefreshRecentSales = (businessId: string, userId: string, force = false, now = Date.now()) =>
  maybeRefreshDocs('sale', businessId, userId, force, now)

/**
 * Every kind, one after another. A kind that fails (no connection, or not allowed) is skipped
 * and tried again on the next run.
 */
export async function maybeRefreshAllDocs(businessId: string, userId: string, force = false, now = Date.now()) {
  for (const kind of DOC_KINDS) await maybeRefreshDocs(kind, businessId, userId, force, now).catch(() => undefined)
}

/** Offline list with the same filters as the Sales page (dates are business dates, YYYY-MM-DD). */
export async function cachedSales(
  businessId: string,
  userId: string,
  f: { from?: string; to?: string; query?: string } = {},
): Promise<SaleHeader[]> {
  const q = (f.query ?? '').toLowerCase()
  return (await owned('sale', businessId, userId))
    .map((d) => (d.detail as SaleDetail).header)
    .filter(
      (h) =>
        (!f.from || h.business_date >= f.from) &&
        (!f.to || h.business_date <= f.to) &&
        (!q || h.invoice_number.toLowerCase().includes(q)),
    )
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
}

/** Offline list of proformas or purchases, newest first, optionally by status (undefined: no copy yet). */
export async function cachedHeaders<K extends 'proforma' | 'purchase'>(
  kind: K,
  businessId: string,
  userId: string,
  status?: string,
): Promise<Detail[K]['header'][] | undefined> {
  if (!(await recentDocsInfo(kind, businessId, userId))) return undefined
  return (await owned(kind, businessId, userId))
    .map((d) => (d.detail as Detail[K]).header)
    .filter((h) => !status || h.status === status)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
}

async function cachedDetail<K extends DocKind>(kind: K, userId: string, id: string): Promise<Detail[K] | undefined> {
  const d = await db.docs.get(`${userId}:${id}`)
  return d?.kind === kind ? (d.detail as Detail[K]) : undefined
}
export const cachedSale = (userId: string, id: string) => cachedDetail('sale', userId, id)
export const cachedProforma = (userId: string, id: string) => cachedDetail('proforma', userId, id)
export const cachedPurchase = (userId: string, id: string) => cachedDetail('purchase', userId, id)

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
