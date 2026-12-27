import { supabase } from './supabaseClient'
import { unwrap } from './services'

/**
 * Offline selling gateway (Phase 5): devices, their invoice number pools and the catalog
 * snapshot a device keeps for selling without a connection. The server re-checks everything.
 */
export type DeviceStatus = 'active' | 'revoked'

export interface DeviceRegistration {
  id: string
  device_code: string
  offline_max_hours: number
}

export interface NumberPool {
  status: DeviceStatus
  offline_max_hours: number
  numbers: string[]
}

export interface DeviceRow {
  id: string
  branch_id: string
  device_code: string
  label: string
  status: DeviceStatus
  offline_max_hours: number
  last_seen_at: string | null
  revoked_at: string | null
  created_at: string
}

export interface SnapshotProduct {
  id: string
  sku: string
  name_en: string
  name_ar: string | null
  unit_id: string
  selling_price: string
  price_includes_vat: boolean
  tax_code: string
  has_variants: boolean
  track_stock: boolean
  open_price: boolean | null
  category_id?: string | null
}

export interface SnapshotVariant {
  id: string
  product_id: string
  sku: string
  name_en: string
  name_ar: string | null
  selling_price: string | null
}

export interface SnapshotCode {
  code: string
  product_id: string
  variant_id: string | null
}

export interface SnapshotCustomer {
  id: string
  name: string
  mobile: string | null
  vat_number: string | null
}

export interface CatalogSnapshot {
  products: SnapshotProduct[]
  variants: SnapshotVariant[]
  codes: SnapshotCode[]
  customers: SnapshotCustomer[]
}

const PAGE = 1000

/** Read every row of a query in pages (PostgREST returns at most 1,000 at a time). */
async function all<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += PAGE) {
    const rows = ((await unwrap(page(from, from + PAGE - 1))) ?? []) as T[]
    out.push(...rows)
    if (rows.length < PAGE) return out
  }
}

export const deviceService = {
  async register(businessId: string, branchId: string, label: string): Promise<DeviceRegistration> {
    return unwrap(supabase.rpc('register_device', { p_business: businessId, p_branch: branchId, p_label: label }))
  },

  async reserveNumbers(deviceId: string, count = 50): Promise<NumberPool> {
    return unwrap(supabase.rpc('reserve_invoice_numbers', { p_device: deviceId, p_count: count }))
  },

  async revoke(deviceId: string): Promise<void> {
    await unwrap(supabase.rpc('revoke_device', { p_device: deviceId }))
  },

  async list(businessId: string): Promise<DeviceRow[]> {
    const rows = await unwrap(
      supabase
        .from('device_registrations')
        .select('id, branch_id, device_code, label, status, offline_max_hours, last_seen_at, revoked_at, created_at')
        .eq('business_id', businessId)
        .order('device_code'),
    )
    return (rows ?? []) as DeviceRow[]
  },

  /** Active products, variants, codes and customers: what the till needs to sell offline. */
  async snapshot(businessId: string): Promise<CatalogSnapshot> {
    const [products, variants, codes, customers] = await Promise.all([
      all<SnapshotProduct>((a, b) =>
        supabase
          .from('products')
          .select(
            'id, sku, name_en, name_ar, unit_id, selling_price, price_includes_vat, tax_code, has_variants, track_stock, open_price, category_id',
          )
          .eq('business_id', businessId)
          .eq('is_active', true)
          .order('id')
          .range(a, b),
      ),
      all<SnapshotVariant>((a, b) =>
        supabase
          .from('product_variants')
          .select('id, product_id, sku, name_en, name_ar, selling_price')
          .eq('business_id', businessId)
          .eq('is_active', true)
          .order('id')
          .range(a, b),
      ),
      all<SnapshotCode>((a, b) =>
        supabase
          .from('product_codes')
          .select('code, product_id, variant_id')
          .eq('business_id', businessId)
          .order('code')
          .range(a, b),
      ),
      all<SnapshotCustomer>((a, b) =>
        supabase
          .from('customers')
          .select('id, name, mobile, vat_number')
          .eq('business_id', businessId)
          .eq('is_active', true)
          .order('id')
          .range(a, b),
      ),
    ])
    return { products, variants, codes, customers }
  },
}
