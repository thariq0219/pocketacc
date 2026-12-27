import { deviceService, type CatalogSnapshot } from '../../data/api/devices'
import { db, getMeta, setMeta, type CachedCustomer, type CachedItem } from './db'

/**
 * The device's copy of the catalog. Refreshed while online (at most every few minutes),
 * read by the POS when the server cannot be reached. Prices here are the device's prices:
 * the server accepts them for offline sales and flags any difference (docs/OFFLINE_SYNC.md §6).
 */
const catalogKey = (businessId: string) => `catalog:${businessId}`
const REFRESH_EVERY_MS = 10 * 60_000

export const itemKey = (businessId: string, productId: string, variantId: string | null) =>
  `${businessId}:${productId}:${variantId ?? ''}`

const norm = (s: string) => s.trim().toLowerCase()

/** Flatten a snapshot into sellable items: products without variants, and each variant. */
export function toCachedItems(businessId: string, s: CatalogSnapshot): CachedItem[] {
  const codes = new Map<string, string[]>()
  for (const c of s.codes) {
    const k = `${c.product_id}:${c.variant_id ?? ''}`
    codes.set(k, [...(codes.get(k) ?? []), c.code.toUpperCase()])
  }
  const byProduct = new Map(s.products.map((p) => [p.id, p]))
  const items: CachedItem[] = []
  for (const p of s.products) {
    if (p.has_variants) continue
    const own = codes.get(`${p.id}:`) ?? []
    items.push({
      key: itemKey(businessId, p.id, null),
      business_id: businessId,
      product_id: p.id,
      variant_id: null,
      sku: p.sku,
      name_en: p.name_en,
      name_ar: p.name_ar,
      product_en: null,
      product_ar: null,
      selling_price: String(p.selling_price),
      price_includes_vat: p.price_includes_vat,
      tax_code: p.tax_code,
      unit_id: p.unit_id,
      open_price: p.open_price ?? false,
      track_stock: p.track_stock,
      category_id: p.category_id ?? null,
      search: norm(`${p.name_en} ${p.name_ar ?? ''} ${p.sku} ${own.join(' ')}`),
      codes: [...new Set([p.sku.toUpperCase(), ...own])],
    })
  }
  for (const v of s.variants) {
    const p = byProduct.get(v.product_id)
    if (!p) continue // product inactive
    // A barcode on the product itself matches every variant (the cashier then picks one).
    const own = [...(codes.get(`${p.id}:${v.id}`) ?? []), ...(codes.get(`${p.id}:`) ?? [])]
    items.push({
      key: itemKey(businessId, p.id, v.id),
      business_id: businessId,
      product_id: p.id,
      variant_id: v.id,
      sku: v.sku,
      name_en: v.name_en,
      name_ar: v.name_ar,
      product_en: p.name_en,
      product_ar: p.name_ar,
      selling_price: String(v.selling_price ?? p.selling_price),
      price_includes_vat: p.price_includes_vat,
      tax_code: p.tax_code,
      unit_id: p.unit_id,
      open_price: p.open_price ?? false,
      track_stock: p.track_stock,
      category_id: p.category_id ?? null,
      search: norm(`${p.name_en} ${p.name_ar ?? ''} ${v.name_en} ${v.name_ar ?? ''} ${v.sku} ${p.sku} ${own.join(' ')}`),
      codes: [...new Set([v.sku.toUpperCase(), p.sku.toUpperCase(), ...own])],
    })
  }
  return items
}

export interface CatalogInfo {
  synced_at: string
  items: number
  customers: number
}

export const catalogInfo = (businessId: string) => getMeta<CatalogInfo>(catalogKey(businessId))

/** Replace the business's cached catalog with a fresh snapshot (one transaction). */
export async function refreshCatalog(businessId: string, force = false, now = Date.now()): Promise<CatalogInfo> {
  const info = await catalogInfo(businessId)
  if (!force && info && now - Date.parse(info.synced_at) < REFRESH_EVERY_MS) return info
  const snap = await deviceService.snapshot(businessId)
  const items = toCachedItems(businessId, snap)
  const customers: CachedCustomer[] = snap.customers.map((c) => ({
    ...c,
    business_id: businessId,
    search: norm(`${c.name} ${c.mobile ?? ''}`),
  }))
  const next: CatalogInfo = { synced_at: new Date(now).toISOString(), items: items.length, customers: customers.length }
  await db.transaction('rw', db.items, db.customers, db.meta, async () => {
    await db.items.where('business_id').equals(businessId).delete()
    await db.customers.where('business_id').equals(businessId).delete()
    await db.items.bulkPut(items)
    await db.customers.bulkPut(customers)
    await setMeta(catalogKey(businessId), next)
  })
  return next
}

/** Name / SKU / barcode search; every word must match. */
export async function searchCached(businessId: string, query: string, limit = 10): Promise<CachedItem[]> {
  const words = norm(query).split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  return db.items
    .where('business_id')
    .equals(businessId)
    .filter((i) => words.every((w) => i.search.includes(w)))
    .limit(limit)
    .toArray()
}

/** Exact scanner match: barcode or SKU. A product barcode returns all its variants. */
export async function lookupCached(businessId: string, code: string): Promise<CachedItem[]> {
  const c = code.trim().toUpperCase()
  if (!c) return []
  return (await db.items.where('codes').equals(c).toArray()).filter((i) => i.business_id === businessId)
}

export async function searchCachedCustomers(businessId: string, query: string, limit = 20): Promise<CachedCustomer[]> {
  const q = norm(query).replace(/\s+/g, ' ')
  return db.customers
    .where('business_id')
    .equals(businessId)
    .filter((c) => !q || c.search.includes(q) || (c.mobile ?? '').includes(q.replace(/\s/g, '')))
    .limit(limit)
    .toArray()
}

/** Names of cached items, for printing an offline receipt in both languages. */
export async function cachedNames(businessId: string, lines: { product_id: string; variant_id: string | null }[]) {
  const rows = await db.items.bulkGet(lines.map((l) => itemKey(businessId, l.product_id, l.variant_id)))
  return rows.map((r) => {
    if (!r) return null
    if (!r.product_en) return { sku: r.sku, name_en: r.name_en, name_ar: r.name_ar }
    const hasAr = Boolean(r.product_ar || r.name_ar)
    return {
      sku: r.sku,
      name_en: `${r.product_en} – ${r.name_en}`,
      name_ar: hasAr ? `${r.product_ar ?? r.product_en} – ${r.name_ar ?? r.name_en}` : null,
    }
  })
}
