import Dexie, { type Table } from 'dexie'
import type { PurchaseHeader, PurchaseLine } from '../../data/api/purchasing'
import type { ProformaHeader, ProformaItem, SaleDetail, SaleInput, SaleResult } from '../../data/api/sales'

/**
 * The device's own database (IndexedDB via Dexie), see docs/OFFLINE_SYNC.md.
 * - items / customers: a read-only copy of the catalog for selling without a connection.
 * - meta: device registration and its invoice numbers, catalog sync time, cached app data.
 * - outbox: sales made offline, kept until the server has applied them. Never purged while unsynced.
 * - docs: read-only copies of the newest documents (sales, proformas, purchases) the signed-in user may see (recentSales.ts),
 *   wiped on sign-out.
 */

/** One sellable line of the catalog: a product without variants, or one variant. */
export interface CachedItem {
  /** `${business_id}:${product_id}:${variant_id ?? ''}` */
  key: string
  business_id: string
  product_id: string
  variant_id: string | null
  sku: string
  name_en: string
  name_ar: string | null
  /** The parent product's names (variants only). */
  product_en: string | null
  product_ar: string | null
  selling_price: string
  price_includes_vat: boolean
  tax_code: string
  unit_id: string
  open_price: boolean
  track_stock: boolean
  /** For the restaurant menu tiles (absent in copies saved before it was added). */
  category_id?: string | null
  /** Lower-case names and codes, for searching. */
  search: string
  /** Upper-case SKU and barcodes, for scanner lookups. */
  codes: string[]
}

export interface CachedCustomer {
  id: string
  business_id: string
  name: string
  mobile: string | null
  vat_number: string | null
  search: string
}

export type SyncState = 'pending' | 'synchronizing' | 'synced' | 'failed' | 'requires_attention'

/** What create_sale receives for an offline sale. */
export interface OfflineSaleInput extends SaleInput {
  offline: true
  device_id: string
  device_created_at: string
  invoice_number: string
}

export interface OutboxEntry {
  /** The sale id (also the outbox key). */
  id: string
  business_id: string
  branch_id: string
  user_id: string
  invoice_number: string
  grand_total: string
  created_at: string
  payload: OfflineSaleInput
  state: SyncState
  attempts: number
  /** Epoch ms; 0 = as soon as possible. */
  next_attempt_at: number
  last_error: string | null
  synced_at: string | null
  result: (SaleResult & { flags?: string[] }) | null
}

/** A read-only copy of one document for viewing and reprinting offline. */
export interface CachedDoc {
  /** `${user_id}:${id}` */
  key: string
  business_id: string
  user_id: string
  kind: DocKind
  id: string
  created_at: string
  /** Changes when the server copy changes (status, payments). */
  sig: string
  detail: SaleDetail | { header: ProformaHeader; items: ProformaItem[] } | { header: PurchaseHeader; lines: PurchaseLine[] }
}

export type DocKind = 'sale' | 'proforma' | 'purchase'

export interface MetaRow {
  key: string
  value: unknown
}

export class OfflineDb extends Dexie {
  items!: Table<CachedItem, string>
  customers!: Table<CachedCustomer, string>
  meta!: Table<MetaRow, string>
  outbox!: Table<OutboxEntry, string>
  docs!: Table<CachedDoc, string>

  constructor(name = 'pocketacc') {
    super(name)
    this.version(1).stores({
      items: 'key, business_id, *codes',
      customers: 'id, business_id',
      meta: 'key',
      outbox: 'id, business_id, state, created_at',
    })
    this.version(2).stores({ docs: 'key, [business_id+user_id], created_at' })
  }
}

export const db = new OfflineDb()

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return (await db.meta.get(key))?.value as T | undefined
}

export async function setMeta(key: string, value: unknown) {
  await db.meta.put({ key, value })
}

/** Ask the browser not to evict our data under storage pressure (best effort). */
export async function requestPersistence(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false
  } catch {
    return false
  }
}
