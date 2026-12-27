import { Money } from '../../domain/money'
import { supabase } from './supabaseClient'
import { unwrap } from './services'
import { AppError } from './errors'
import { ASSETS_BUCKET } from './storage'
import type { StatementPeriod } from './sales'

export interface Supplier {
  id: string
  business_id: string
  name: string
  contact_person: string | null
  mobile: string | null
  email: string | null
  vat_number: string | null
  payment_terms_days: number
  notes: string | null
  is_active: boolean
  /** The built-in "Paid directly" supplier for costs recorded without one (not listed, not editable). */
  is_system?: boolean
}

export interface SupplierBalance {
  supplier_id: string
  purchased: string
  returned: string
  paid: string
  balance: string
}

export type PurchaseStatus = 'draft' | 'posted' | 'cancelled'
export type PoStatus = 'draft' | 'ordered' | 'partially_received' | 'received' | 'cancelled'

export interface PurchaseHeader {
  id: string
  business_id: string
  branch_id: string
  supplier_id: string
  po_id: string | null
  number: string | null
  status: PurchaseStatus
  supplier_invoice_no: string | null
  invoice_date: string
  notes: string | null
  subtotal: string
  vat_total: string
  grand_total: string
  version: number
  created_at: string
}

export interface PurchaseLine {
  id?: string
  line_no?: number
  po_item_id?: string | null
  product_id: string
  variant_id: string | null
  quantity: string
  unit_cost: string
  tax_code: string
  tax_rate?: string
  line_net?: string
  line_vat?: string
  line_total?: string
}

export interface PurchaseOrderHeader {
  id: string
  business_id: string
  branch_id: string
  supplier_id: string
  number: string | null
  status: PoStatus
  order_date: string
  expected_date: string | null
  notes: string | null
  subtotal: string
  vat_total: string
  grand_total: string
  version: number
  created_at: string
}

export interface PoLine extends PurchaseLine {
  qty_received?: string
}

export interface PurchaseInput {
  business_id: string
  id?: string
  version?: number
  branch_id: string
  supplier_id: string
  po_id?: string | null
  supplier_invoice_no?: string
  invoice_date?: string
  notes?: string
  lines: PurchaseLine[]
}

export interface PurchaseOrderInput {
  business_id: string
  id?: string
  version?: number
  branch_id: string
  supplier_id: string
  order_date?: string
  expected_date?: string | null
  notes?: string
  lines: PurchaseLine[]
}

const supplierCols =
  'id, business_id, name, contact_person, mobile, email, vat_number, payment_terms_days, notes, is_active, is_system'
const purchaseCols =
  'id, business_id, branch_id, supplier_id, po_id, number, status, supplier_invoice_no, invoice_date, notes, subtotal, vat_total, grand_total, version, created_at'
const lineCols =
  'id, line_no, po_item_id, product_id, variant_id, quantity, unit_cost, tax_code, tax_rate, line_net, line_vat, line_total'
const poCols =
  'id, business_id, branch_id, supplier_id, number, status, order_date, expected_date, notes, subtotal, vat_total, grand_total, version, created_at'
const poLineCols =
  'id, line_no, product_id, variant_id, quantity, unit_cost, tax_code, tax_rate, line_net, line_vat, qty_received'

/** PostgREST returns numeric columns as JSON numbers; normalise every money field to a string. */
function stringify<T extends object>(row: T, keys: string[]): T {
  const out = { ...row } as Record<string, unknown>
  for (const k of keys)
    if (out[k] !== null && out[k] !== undefined)
      out[k] = typeof out[k] === 'number' ? Money.of(String(out[k])).toString() : String(out[k])
  return out as T
}
const moneyKeys = [
  'subtotal',
  'vat_total',
  'grand_total',
  'quantity',
  'unit_cost',
  'tax_rate',
  'line_net',
  'line_vat',
  'line_total',
  'qty_received',
]

export interface PurchaseAttachment {
  id: string
  purchase_id: string
  path: string
  file_name: string
  mime_type: string
  size_bytes: number
  created_at: string
}

/** Accepted proof-of-purchase files and their extensions (same list as the database). */
export const ATTACHMENT_TYPES: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024

export interface SupplierStatement {
  supplier: { id: string; name: string; mobile: string | null; email: string | null; vat_number: string | null }
  balance: string
  period: StatementPeriod
  entries: {
    at: string
    date: string
    kind: 'purchase' | 'purchase_return' | 'payment'
    id: string
    number: string
    debit: string | null
    credit: string | null
    balance: string
    note: string | null
  }[]
}

/** A payment made to a supplier, as printed on its voucher (PV-…). */
export interface SupplierPaymentVoucher {
  id: string
  number: string
  paid_at: string
  created_at: string
  amount: string
  method: 'cash' | 'card' | 'bank_transfer' | 'cheque'
  reference: string | null
  notes: string | null
  from_bill: boolean
  supplier: { id: string; name: string; mobile: string | null; vat_number: string | null }
  purchase: { number: string | null; supplier_invoice_no: string | null } | null
  /** What is still owed to the supplier now. */
  balance: string | null
}

export const purchasingService = {
  async paymentVoucher(paymentId: string): Promise<SupplierPaymentVoucher | null> {
    return unwrap(supabase.rpc('supplier_payment_voucher', { p_payment: paymentId })) as Promise<SupplierPaymentVoucher | null>
  },

  async suppliers(businessId: string): Promise<Supplier[]> {
    return ((await unwrap(supabase.from('suppliers').select(supplierCols).eq('business_id', businessId).order('name'))) ??
      []) as Supplier[]
  },

  async saveSupplier(s: Omit<Supplier, 'id' | 'is_system'> & { id?: string }) {
    const { id, business_id, ...fields } = s
    if (id) await unwrap(supabase.from('suppliers').update(fields).eq('id', id))
    else await unwrap(supabase.from('suppliers').insert({ business_id, ...fields }))
  },

  async balances(businessId: string): Promise<SupplierBalance[]> {
    return ((await unwrap(supabase.rpc('supplier_balances', { p_business: businessId }))) ?? []) as SupplierBalance[]
  },

  /** Statement of account for a supplier over a period (purchases, returns, payments). */
  async supplierStatement(businessId: string, supplierId: string, from?: string, to?: string): Promise<SupplierStatement> {
    return unwrap(
      supabase.rpc('supplier_statement', {
        p_business: businessId,
        p_supplier: supplierId,
        p_from: from || null,
        p_to: to || null,
      }),
    ) as Promise<SupplierStatement>
  },

  async recordPayment(p: {
    business_id: string
    supplier_id: string
    amount: string
    method: 'cash' | 'card' | 'bank_transfer' | 'cheque'
    reference?: string
    paid_at?: string
    idempotency_key: string
  }): Promise<string> {
    return unwrap(supabase.rpc('record_supplier_payment', { p }))
  },

  async purchases(businessId: string, status?: PurchaseStatus): Promise<PurchaseHeader[]> {
    let q = supabase
      .from('purchases')
      .select(purchaseCols)
      .eq('business_id', businessId)
      .eq('kind', 'stock') // bills have their own page
      .order('created_at', { ascending: false })
      .limit(200)
    if (status) q = q.eq('status', status)
    return (((await unwrap(q)) ?? []) as PurchaseHeader[]).map((r) => stringify(r, moneyKeys))
  },

  /** Newest stock purchases (headers only), for the offline copy; `after` = only newer ones. */
  async recentPurchases(businessId: string, limit: number, after?: string): Promise<PurchaseHeader[]> {
    let q = supabase
      .from('purchases')
      .select(purchaseCols)
      .eq('business_id', businessId)
      .eq('kind', 'stock')
      .order('created_at', { ascending: false })
      .limit(limit)
    if (after) q = q.gt('created_at', after)
    return (((await unwrap(q)) ?? []) as PurchaseHeader[]).map((r) => stringify(r, moneyKeys))
  },

  /** Several purchases with their lines in one request (offline copy, read-only). */
  async purchaseDetails(ids: string[]): Promise<{ header: PurchaseHeader; lines: PurchaseLine[] }[]> {
    if (ids.length === 0) return []
    type Row = PurchaseHeader & { purchase_items: PurchaseLine[] }
    const rows = ((await unwrap(
      supabase.from('purchases').select(`${purchaseCols}, purchase_items(${lineCols})`).in('id', ids),
    )) ?? []) as Row[]
    return rows.map(({ purchase_items, ...h }) => ({
      header: stringify(h as PurchaseHeader, moneyKeys),
      lines: (purchase_items ?? []).map((l) => stringify(l, moneyKeys)).sort((a, b) => (a.line_no ?? 0) - (b.line_no ?? 0)),
    }))
  },

  async purchase(id: string): Promise<{ header: PurchaseHeader; lines: PurchaseLine[] }> {
    const header = (await unwrap(supabase.from('purchases').select(purchaseCols).eq('id', id).single())) as PurchaseHeader
    const lines = ((await unwrap(supabase.from('purchase_items').select(lineCols).eq('purchase_id', id).order('line_no'))) ??
      []) as PurchaseLine[]
    return { header: stringify(header, moneyKeys), lines: lines.map((l) => stringify(l, moneyKeys)) }
  },

  async savePurchase(p: PurchaseInput): Promise<string> {
    return unwrap(supabase.rpc('save_purchase', { p }))
  },

  async postPurchase(id: string): Promise<string> {
    return unwrap(supabase.rpc('post_purchase', { p_purchase: id }))
  },

  async cancelPurchase(id: string) {
    await unwrap(supabase.rpc('cancel_purchase', { p_purchase: id }))
  },

  async postReturn(p: {
    business_id: string
    branch_id: string
    supplier_id: string
    purchase_id: string
    reason?: string
    idempotency_key: string
    lines: { purchase_item_id: string; quantity: string }[]
  }): Promise<string> {
    return unwrap(supabase.rpc('post_purchase_return', { p }))
  },

  async returnedQuantities(purchaseId: string): Promise<Record<string, string>> {
    const ret = ((await unwrap(supabase.from('purchase_returns').select('id').eq('purchase_id', purchaseId))) ?? []) as {
      id: string
    }[]
    if (ret.length === 0) return {}
    const rows = ((await unwrap(
      supabase
        .from('purchase_return_items')
        .select('purchase_item_id, quantity')
        .in(
          'return_id',
          ret.map((r) => r.id),
        ),
    )) ?? []) as { purchase_item_id: string | null; quantity: number | string }[]
    const out: Record<string, string> = {}
    for (const r of rows) {
      if (!r.purchase_item_id) continue
      // numeric(14,3) fits a double exactly enough that String() round-trips; sum in decimal.
      out[r.purchase_item_id] = Money.of(out[r.purchase_item_id] ?? '0')
        .plus(String(r.quantity))
        .toString()
    }
    return out
  },

  async purchaseOrders(businessId: string): Promise<PurchaseOrderHeader[]> {
    return (
      ((await unwrap(
        supabase
          .from('purchase_orders')
          .select(poCols)
          .eq('business_id', businessId)
          .order('created_at', { ascending: false })
          .limit(200),
      )) ?? []) as PurchaseOrderHeader[]
    ).map((r) => stringify(r, moneyKeys))
  },

  async purchaseOrder(id: string): Promise<{ header: PurchaseOrderHeader; lines: PoLine[] }> {
    const header = (await unwrap(supabase.from('purchase_orders').select(poCols).eq('id', id).single())) as PurchaseOrderHeader
    const lines = ((await unwrap(supabase.from('purchase_order_items').select(poLineCols).eq('po_id', id).order('line_no'))) ??
      []) as PoLine[]
    return { header: stringify(header, moneyKeys), lines: lines.map((l) => stringify(l, moneyKeys)) }
  },

  async savePurchaseOrder(p: PurchaseOrderInput): Promise<string> {
    return unwrap(supabase.rpc('save_purchase_order', { p }))
  },

  async setPurchaseOrderStatus(id: string, status: 'ordered' | 'cancelled') {
    await unwrap(supabase.rpc('set_purchase_order_status', { p_po: id, p_status: status }))
  },

  async receivePurchaseOrder(id: string): Promise<string> {
    return unwrap(supabase.rpc('receive_purchase_order', { p_po: id }))
  },

  /** Supplier invoice copies (proof of purchase) stored with a purchase. */
  async attachments(purchaseId: string): Promise<PurchaseAttachment[]> {
    return ((await unwrap(
      supabase
        .from('purchase_attachments')
        .select('id, purchase_id, path, file_name, mime_type, size_bytes, created_at')
        .eq('purchase_id', purchaseId)
        .order('created_at'),
    )) ?? []) as PurchaseAttachment[]
  },

  async addAttachment(businessId: string, purchaseId: string, file: File): Promise<void> {
    const ext = ATTACHMENT_TYPES[file.type]
    if (!ext) throw new AppError('invalid_attachment_type')
    if (file.size > MAX_ATTACHMENT_BYTES) throw new AppError('attachment_too_large')
    const path = `${businessId}/purchases/${purchaseId}/${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}.${ext}`
    await unwrap(supabase.storage.from(ASSETS_BUCKET).upload(path, file, { contentType: file.type, upsert: false }))
    try {
      await unwrap(
        supabase.rpc('add_purchase_attachment', {
          p_purchase: purchaseId,
          p_path: path,
          p_file_name: file.name.slice(0, 120) || 'invoice',
          p_mime_type: file.type,
          p_size_bytes: file.size,
        }),
      )
    } catch (e) {
      await supabase.storage.from(ASSETS_BUCKET).remove([path])
      throw e
    }
  },

  async deleteAttachment(id: string): Promise<void> {
    const path = (await unwrap(supabase.rpc('delete_purchase_attachment', { p_attachment: id }))) as string | null
    if (path) await supabase.storage.from(ASSETS_BUCKET).remove([path])
  },

  /** A link valid for 5 minutes; the bucket is private. */
  async attachmentUrl(path: string): Promise<string> {
    const { data, error } = await supabase.storage.from(ASSETS_BUCKET).createSignedUrl(path, 300)
    if (error || !data) throw new AppError('not_found')
    return data.signedUrl
  },
}
