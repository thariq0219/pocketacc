import { supabase } from './supabaseClient'
import { unwrap } from './services'
import { ASSETS_BUCKET } from './storage'

/**
 * Catalog, inventory and purchasing gateways (Phase 3). All money values cross the wire
 * as decimal strings; every call is re-checked server-side (RLS / SECURITY DEFINER RPCs).
 */

export interface Named {
  id: string
  name_en: string
  name_ar: string | null
}
export interface Unit extends Named {
  business_id: string | null
  code: string
  allows_decimal: boolean
  is_active: boolean
}
export interface Category extends Named {
  business_id: string
  parent_id: string | null
  sort_order: number
  is_active: boolean
}
export interface Brand {
  id: string
  business_id: string
  name: string
  is_active: boolean
}
export interface Branch extends Named {
  code: string
  is_active: boolean
}
export interface TaxConfig {
  code: string
  kind: string
  name_en: string
  name_ar: string | null
  rate: string
  is_default: boolean
}

export interface ProductListItem {
  id: string
  sku: string
  name_en: string
  name_ar: string | null
  category_id: string | null
  brand_id: string | null
  unit_id: string
  selling_price: string
  wholesale_price: string | null
  purchase_price: string | null
  price_includes_vat: boolean
  tax_code: string
  min_stock: string
  has_variants: boolean
  track_stock: boolean
  /** Price is entered at the sale (services, recharge cards). */
  open_price?: boolean
  is_active: boolean
  image_path: string | null
  version: number
  on_hand: string
  barcodes: string[]
}

export interface VariantInput {
  id?: string
  sku: string
  name_en: string
  name_ar?: string | null
  attributes?: Record<string, string>
  purchase_price?: string | null
  selling_price?: string | null
  wholesale_price?: string | null
  is_active: boolean
  barcodes: string[]
}

export interface ProductInput {
  business_id: string
  id?: string
  version?: number
  sku: string
  name_en: string
  name_ar?: string | null
  category_id?: string | null
  brand_id?: string | null
  unit_id: string
  description?: string | null
  purchase_price?: string | null
  selling_price: string
  wholesale_price?: string | null
  price_includes_vat: boolean
  tax_code: string
  min_stock: string
  warranty_months?: string | null
  warranty_notes?: string | null
  image_path?: string | null
  has_variants: boolean
  track_stock: boolean
  /** Price is entered at the sale (services, recharge cards). */
  open_price?: boolean
  is_active: boolean
  barcodes: string[]
  variants: VariantInput[]
}

export interface ProductDetail extends Omit<ProductInput, 'variants' | 'warranty_months'> {
  id: string
  version: number
  warranty_months: number | null
  has_movements: boolean
  variants: (VariantInput & { id: string })[]
  stock: { branch_id: string; variant_id: string | null; on_hand: string }[]
}

export interface Paged<T> {
  total: number
  items: T[]
}

export type StockFilter = 'all' | 'low' | 'out' | 'negative'

export interface StockRow {
  product_id: string
  variant_id: string | null
  sku: string
  name_en: string
  name_ar: string | null
  variant_name_en: string | null
  variant_name_ar: string | null
  on_hand: string
  min_stock: string
  value: string | null
}

export interface Valuation {
  items_in_stock: number
  total_quantity: string
  total_value: string
  low_count: number
  negative_count: number
  open_discrepancies: number
}

export interface Movement {
  id: string
  branch_id: string
  type: string
  quantity: string
  unit_cost: string | null
  balance_after: string
  ref_table: string
  ref_id: string
  ref_number: string | null
  ref_parent_id?: string | null
  user_name?: string | null
  reason: string | null
  at: string
}

export interface ImportRow {
  sku: string
  name_en: string
  name_ar?: string
  category?: string
  brand?: string
  unit?: string
  barcode?: string
  selling_price?: string
  purchase_price?: string
  wholesale_price?: string
  tax_code?: string
  min_stock?: string
  warranty_months?: string
  description?: string
}
export interface ImportResult {
  created: number
  updated: number
  errors: { row: number; sku: string | null; error: string; detail: string }[]
}

export { ASSETS_BUCKET }

export const catalogService = {
  async units(businessId: string): Promise<Unit[]> {
    const rows = await unwrap(
      supabase
        .from('units')
        .select('id, business_id, code, name_en, name_ar, allows_decimal, is_active')
        .or(`business_id.is.null,business_id.eq.${businessId}`)
        .order('code'),
    )
    return (rows ?? []) as Unit[]
  },

  async categories(businessId: string): Promise<Category[]> {
    const rows = await unwrap(
      supabase
        .from('categories')
        .select('id, business_id, parent_id, name_en, name_ar, sort_order, is_active')
        .eq('business_id', businessId)
        .order('sort_order')
        .order('name_en'),
    )
    return (rows ?? []) as Category[]
  },

  async saveCategory(c: {
    id?: string
    business_id: string
    name_en: string
    name_ar?: string | null
    parent_id?: string | null
    is_active?: boolean
  }) {
    const fields = {
      name_en: c.name_en.trim(),
      name_ar: c.name_ar?.trim() || null,
      parent_id: c.parent_id || null,
      is_active: c.is_active ?? true,
    }
    if (c.id) await unwrap(supabase.from('categories').update(fields).eq('id', c.id))
    else await unwrap(supabase.from('categories').insert({ business_id: c.business_id, ...fields }))
  },

  async brands(businessId: string): Promise<Brand[]> {
    const rows = await unwrap(
      supabase.from('brands').select('id, business_id, name, is_active').eq('business_id', businessId).order('name'),
    )
    return (rows ?? []) as Brand[]
  },

  async saveBrand(b: { id?: string; business_id: string; name: string; is_active?: boolean }) {
    const fields = { name: b.name.trim(), is_active: b.is_active ?? true }
    if (b.id) await unwrap(supabase.from('brands').update(fields).eq('id', b.id))
    else await unwrap(supabase.from('brands').insert({ business_id: b.business_id, ...fields }))
  },

  async branches(businessId: string): Promise<Branch[]> {
    const rows = await unwrap(
      supabase.from('branches').select('id, code, name_en, name_ar, is_active').eq('business_id', businessId).order('code'),
    )
    return (rows ?? []) as Branch[]
  },

  async taxes(businessId: string): Promise<TaxConfig[]> {
    const rows = await unwrap(
      supabase
        .from('tax_configurations')
        .select('code, kind, name_en, name_ar, rate, is_default')
        .eq('business_id', businessId)
        .is('effective_to', null)
        .order('code'),
    )
    return ((rows ?? []) as TaxConfig[]).map((t) => ({ ...t, rate: String(t.rate) }))
  },

  async search(
    businessId: string,
    opts: {
      query?: string
      categoryId?: string | null
      brandId?: string | null
      status?: 'active' | 'inactive' | 'all'
      limit?: number
      offset?: number
    },
  ): Promise<Paged<ProductListItem>> {
    return unwrap(
      supabase.rpc('search_products', {
        p_business: businessId,
        p_query: opts.query || null,
        p_category: opts.categoryId || null,
        p_brand: opts.brandId || null,
        p_status: opts.status ?? 'active',
        p_limit: opts.limit ?? 50,
        p_offset: opts.offset ?? 0,
      }),
    )
  },

  async get(productId: string): Promise<ProductDetail> {
    return unwrap(supabase.rpc('get_product', { p_product: productId }))
  },

  /** Names/SKUs for saved document lines, keyed "productId:variantId". */
  async itemNames(
    productIds: string[],
    variantIds: string[],
  ): Promise<Map<string, { sku: string; name_en: string; name_ar: string | null }>> {
    const out = new Map<string, { sku: string; name_en: string; name_ar: string | null }>()
    if (productIds.length === 0) return out
    const products = ((await unwrap(supabase.from('products').select('id, sku, name_en, name_ar').in('id', productIds))) ??
      []) as {
      id: string
      sku: string
      name_en: string
      name_ar: string | null
    }[]
    const variants = variantIds.length
      ? (((await unwrap(
          supabase.from('product_variants').select('id, product_id, sku, name_en, name_ar').in('id', variantIds),
        )) ?? []) as { id: string; product_id: string; sku: string; name_en: string; name_ar: string | null }[])
      : []
    for (const p of products) out.set(`${p.id}:`, { sku: p.sku, name_en: p.name_en, name_ar: p.name_ar })
    for (const v of variants) {
      const p = products.find((x) => x.id === v.product_id)
      out.set(`${v.product_id}:${v.id}`, {
        sku: v.sku,
        name_en: `${p?.name_en ?? ''} – ${v.name_en}`,
        name_ar: p?.name_ar || v.name_ar ? `${p?.name_ar ?? p?.name_en ?? ''} – ${v.name_ar ?? v.name_en}` : null,
      })
    }
    return out
  },

  /** Create an item from the sales screen (name, price, optional barcode); its code comes from the name. */
  async quickAdd(p: {
    business_id: string
    name_en: string
    name_ar?: string
    selling_price: string
    barcode?: string
  }): Promise<{ id: string; sku: string }> {
    return unwrap(supabase.rpc('quick_add_product', { p }))
  },

  async lookup(businessId: string, code: string): Promise<{ product_id: string; variant_id: string | null } | null> {
    return unwrap(supabase.rpc('lookup_code', { p_business: businessId, p_code: code }))
  },

  async save(p: ProductInput): Promise<{ id: string; version: number }> {
    return unwrap(supabase.rpc('save_product', { p }))
  },

  async generateBarcode(businessId: string): Promise<string> {
    return unwrap(supabase.rpc('generate_barcode', { p_business: businessId }))
  },

  async bulkUpdatePrices(p: {
    business_id: string
    field: 'selling_price' | 'wholesale_price'
    mode: 'set' | 'percent' | 'amount'
    value: string
    product_ids?: string[]
    category_id?: string | null
  }): Promise<number> {
    return unwrap(supabase.rpc('bulk_update_prices', { p }))
  },

  async importProducts(businessId: string, rows: ImportRow[], updateExisting: boolean): Promise<ImportResult> {
    return unwrap(supabase.rpc('import_products', { p: { business_id: businessId, rows, update_existing: updateExisting } }))
  },

  /** Uploads to "<business_id>/products/<uuid>.<ext>" in the private bucket; returns the object path. */
  async uploadImage(businessId: string, file: File): Promise<string> {
    const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg'
    const path = `${businessId}/products/${crypto.randomUUID()}.${ext}`
    await unwrap(supabase.storage.from(ASSETS_BUCKET).upload(path, file, { contentType: file.type, upsert: false }))
    return path
  },

  async imageUrl(path: string): Promise<string | null> {
    const { data } = await supabase.storage.from(ASSETS_BUCKET).createSignedUrl(path, 3600)
    return data?.signedUrl ?? null
  },
}

export const inventoryService = {
  async stockReport(
    businessId: string,
    opts: {
      branchId?: string | null
      query?: string
      filter?: StockFilter
      categoryId?: string | null
      limit?: number
      offset?: number
    },
  ): Promise<Paged<StockRow>> {
    return unwrap(
      supabase.rpc('stock_report', {
        p_business: businessId,
        p_branch: opts.branchId || null,
        p_query: opts.query || null,
        p_filter: opts.filter ?? 'all',
        p_category: opts.categoryId || null,
        p_limit: opts.limit ?? 100,
        p_offset: opts.offset ?? 0,
      }),
    )
  },

  async valuation(businessId: string, branchId?: string | null): Promise<Valuation> {
    return unwrap(supabase.rpc('stock_valuation', { p_business: businessId, p_branch: branchId || null }))
  },

  async movements(productId: string, variantId?: string | null, branchId?: string | null, offset = 0): Promise<Paged<Movement>> {
    return unwrap(
      supabase.rpc('item_movements', {
        p_product: productId,
        p_variant: variantId || null,
        p_branch: branchId || null,
        p_limit: 100,
        p_offset: offset,
      }),
    )
  },

  async postAdjustment(p: {
    business_id: string
    branch_id: string
    reason_code: string
    notes?: string
    idempotency_key: string
    lines: {
      product_id: string
      variant_id?: string | null
      mode: 'delta' | 'count'
      quantity?: string
      counted_qty?: string
      unit_cost?: string | null
    }[]
  }): Promise<string> {
    return unwrap(supabase.rpc('post_stock_adjustment', { p }))
  },
}
