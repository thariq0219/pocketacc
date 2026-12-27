import type { ChosenOption, OrderType } from '../../domain/menu'
import type { InvoiceLayout } from '../../domain/invoiceLayout'
import { Money } from '../../domain/money'
import { supabase } from './supabaseClient'
import { unwrap } from './services'
import { ASSETS_BUCKET } from './storage'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
export type PaymentMethod = 'cash' | 'card' | 'bank_transfer'
export type PaymentStatus = 'paid' | 'partial' | 'unpaid' | 'refunded'
export type ProformaStatus = 'draft' | 'sent' | 'accepted' | 'converted' | 'cancelled'
export type ReceiptPaper = '80mm' | '58mm' | 'a4'

export interface Customer {
  id: string
  business_id: string
  name: string
  mobile: string | null
  email: string | null
  vat_number: string | null
  notes: string | null
  is_active: boolean
}

export interface CustomerSnapshot {
  name: string
  mobile: string | null
  vat_number: string | null
  email?: string | null
}

export interface CashSession {
  id: string
  business_id: string
  branch_id: string
  opened_by: string
  opened_at: string
  opening_float: string
  closed_at: string | null
  counted_cash: string | null
  expected_cash: string | null
  variance: string | null
  notes: string | null
}

export interface SessionSummary {
  id: string
  branch_id: string
  opened_at: string
  closed_at: string | null
  opening_float: string
  cash_sales: string
  cash_refunds: string
  card: string
  bank_transfer: string
  invoices: number
  credit_notes: number
  net_sales: string
  on_credit: string
  expected_cash: string
  counted_cash: string | null
  variance: string | null
}

export type SaleLineInput =
  | {
      product_id: string
      variant_id: string | null
      quantity: string
      unit_price?: string
      discount?: string
      /** Restaurant: chosen option ids (priced on the server) and a kitchen note. */
      modifiers?: string[]
      note?: string
    }
  /** One-off proforma line (save_proforma only). */
  | {
      custom: true
      name_en: string
      quantity: string
      unit_price: string
      discount?: string
      tax_code: string
      price_includes_vat: boolean
    }

export interface PaymentInput {
  method: PaymentMethod
  amount: string
  tendered?: string
  reference?: string
}

export interface SaleInput {
  id: string
  business_id: string
  branch_id: string
  idempotency_key: string
  customer_id?: string | null
  proforma_id?: string | null
  invoice_discount?: string
  expected_total?: string
  notes?: string
  lines: SaleLineInput[]
  payments: PaymentInput[]
  order_type?: OrderType
  order_number?: string
  order_ref?: string
}

export interface SaleResult {
  id: string
  invoice_number: string
  grand_total: string
  change: string
  replayed: boolean
}

export interface SaleHeader {
  /** Unguessable token for the public QR view (absent on proformas). */
  public_token?: string | null
  id: string
  business_id: string
  branch_id: string
  cashier_id: string
  doc_type: 'invoice' | 'credit_note'
  invoice_number: string
  original_sale_id: string | null
  proforma_id: string | null
  customer_id: string | null
  customer_snapshot: CustomerSnapshot | null
  status: 'finalized' | 'voided'
  invoice_discount: string
  subtotal: string
  discount_total: string
  taxable_total: string
  vat_total: string
  rounding_adjustment: string
  grand_total: string
  amount_paid: string
  balance_due: string
  payment_status: PaymentStatus
  notes: string | null
  business_date: string
  /** Restaurant: order type, number and car / customer details. */
  order_type?: OrderType | null
  order_number?: string | null
  order_ref?: string | null
  void_reason: string | null
  voided_at: string | null
  created_at: string
}

export interface SaleItem {
  id: string
  line_no: number
  product_id: string
  variant_id: string | null
  sku: string
  name_en: string
  name_ar: string | null
  quantity: string
  unit_price: string
  catalog_price: string
  price_includes_vat: boolean
  line_discount: string
  invoice_discount: string
  tax_code: string
  tax_rate: string
  line_gross: string
  line_net: string
  line_vat: string
  line_total: string
  modifiers?: ChosenOption[] | null
  note?: string | null
}

export interface SalePayment {
  id: string
  method: PaymentMethod
  amount: string
  tendered: string | null
  change_given: string
  reference: string | null
  received_at: string
}

export interface SaleDetail {
  header: SaleHeader
  items: SaleItem[]
  payments: SalePayment[]
  /** The credit note of a void (the whole invoice reversed). */
  creditNote: Pick<SaleHeader, 'id' | 'invoice_number'> | null
  /** Returns of part of the invoice (credit notes). balance_due < 0 is credit against this invoice. */
  returns?: Pick<SaleHeader, 'id' | 'invoice_number' | 'grand_total' | 'balance_due'>[]
  original: Pick<SaleHeader, 'id' | 'invoice_number'> | null
  /** Paid later through customer receipts (not printed on the invoice). */
  collected?: string
}

export interface ReturnableLine {
  line_no: number
  sku: string
  name_en: string
  name_ar: string | null
  sold: string
  returned: string
  /** Line total per unit, for an estimate; the server computes the exact amounts. */
  unit_total: string
}

export interface ReturnInput {
  sale_id: string
  idempotency_key: string
  reason: string
  refund_method: PaymentMethod
  lines: { line_no: number; quantity: string; restock: boolean }[]
}

export interface ReturnResult {
  id: string
  invoice_number: string
  total: string
  credited: string
  refunded: string
  replayed: boolean
}

export interface CustomerReceipt {
  id: string
  number: string
  date: string
  branch_id: string
  method: PaymentMethod
  amount: string
  reference: string | null
  notes: string | null
  status: 'posted' | 'voided'
  void_reason: string | null
  created_at: string
  allocations: { sale_id: string; invoice_number: string; amount: string }[]
}

export interface StatementPeriod {
  from: string | null
  to: string
  opening: string
  closing: string
  count: number
  truncated: boolean
}

export interface CustomerStatement {
  customer: {
    id: string
    name: string
    mobile: string | null
    email: string | null
    vat_number: string | null
    is_active: boolean
  }
  balance: string
  /** The period shown: opening balance before `from`, closing balance at `to`. */
  period: StatementPeriod
  open_invoices: {
    sale_id: string
    invoice_number: string
    date: string
    total: string
    on_credit: string
    collected: string
    open: string
  }[]
  /** Oldest first; only amounts on credit, receipts and voided receipts. */
  entries: {
    at: string
    date: string
    kind: 'invoice' | 'credit_note' | 'receipt' | 'receipt_void'
    id: string
    number: string
    debit: string | null
    credit: string | null
    balance: string
    note: string | null
  }[]
  receipts: CustomerReceipt[]
}

export interface CustomerReceiptResult {
  id: string
  number: string
  amount: string
  change: string
  balance: string | null
  allocations: { sale_id: string; invoice_number: string; amount: string }[]
  replayed: boolean
}

export interface ProformaHeader {
  id: string
  business_id: string
  branch_id: string
  number: string
  status: ProformaStatus
  customer_id: string | null
  customer_snapshot: CustomerSnapshot | null
  issue_date: string
  valid_until: string | null
  notes: string | null
  invoice_discount: string
  subtotal: string
  discount_total: string
  taxable_total: string
  vat_total: string
  grand_total: string
  converted_sale_id: string | null
  version: number
  created_at: string
}

export type ProformaItem = Omit<SaleItem, 'id' | 'catalog_price' | 'product_id' | 'sku'> & {
  id: string
  /** Null on a one-off line. */
  product_id: string | null
  sku: string | null
  custom: boolean
}

export interface ProformaInput {
  id?: string
  version?: number
  business_id: string
  branch_id: string
  customer_id?: string | null
  valid_until?: string | null
  notes?: string
  invoice_discount?: string
  lines: SaleLineInput[]
}

export interface BusinessSettings {
  receipt_paper?: ReceiptPaper
  receipt_footer_en?: string
  receipt_footer_ar?: string
  receipt_show_sku?: boolean
  require_cash_session?: boolean
  /** "<business>/branding/<file>" in the private assets bucket. */
  logo_path?: string | null
  /** Square PNG made from the logo, used as the home-screen icon on the business address. */
  app_icon_path?: string | null
  receipt_show_logo?: boolean
  invoice_template?: InvoiceTemplate
  /** Own A4 layout (domain/invoiceLayout); null = the design's layout. */
  invoice_layout?: InvoiceLayout | null
  invoice_accent?: string
  invoice_terms_en?: string
  invoice_terms_ar?: string
  /** Print a QR code that opens a public copy of the invoice (default on). */
  invoice_qr?: boolean
  /** Sales screen quick buttons (SKU + button text), at most 24. */
  pos_favourites?: PosButton[]
  [key: string]: unknown
}

export interface PosButton {
  sku: string
  label: string
}

export type InvoiceTemplate = 'classic' | 'modern' | 'minimal'

export interface BusinessProfile {
  id: string
  name_en: string
  name_ar: string | null
  legal_name: string | null
  cr_number: string | null
  vat_registered: boolean
  vat_number: string | null
  mobile: string
  email: string
  address: { line1?: string; city?: string }
  timezone: string
  currency: string
  settings: BusinessSettings
  /** Its address: <subdomain>.pocketacc.app (null until chosen). */
  subdomain?: string | null
}

export interface NumberingSetting {
  doc_type: string
  template: string
  scope: 'business' | 'branch'
  reset: 'never' | 'yearly' | 'monthly'
  start_value: number
}

export interface SalesSummary {
  invoices: number
  credit_notes: number
  gross_sales: string
  returns: string
  net_sales: string
  taxable_total: string
  vat_total: string
  discount_total: string
  outstanding: string
  payments: Partial<Record<PaymentMethod, string>>
  days: { date: string; invoices: number; total: string }[]
}

/** Owner "lite" dashboard (owner_dashboard RPC). Money stays decimal strings; costs are never returned. */
export interface OwnerDashboard {
  date: string
  today: {
    invoices: number
    credit_notes: number
    net_sales: string
    vat_total: string
    discount_total: string
    on_credit: string
    average_sale: string
  }
  previous: { invoices: number; net_sales: string }
  payments: Partial<Record<PaymentMethod, string>>
  week: { date: string; invoices: number; total: string }[]
  drawers: {
    id: string
    branch_id: string
    opened_by_name: string | null
    opened_at: string
    closed_at: string | null
    expected_cash: string
    counted_cash: string | null
    variance: string | null
  }[]
  low_stock: {
    count: number
    out_of_stock: number
    items: {
      product_id: string
      variant_id: string | null
      name_en: string
      name_ar: string | null
      variant_name_en: string | null
      variant_name_ar: string | null
      on_hand: string
      min_stock: string
    }[]
  } | null
  credit: { outstanding: string; top: { customer_id: string; name: string; balance: string }[] }
  voids: {
    id: string
    invoice_number: string
    original_sale_id: string | null
    amount: string
    reason: string | null
    cashier_name: string | null
  }[]
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
/** PostgREST returns numeric columns as JSON numbers; money must stay a decimal string. */
function str<T extends object>(row: T, keys: readonly string[]): T {
  const out = { ...row } as Record<string, unknown>
  for (const k of keys)
    if (out[k] !== null && out[k] !== undefined)
      out[k] = typeof out[k] === 'number' ? Money.of(String(out[k])).toString() : String(out[k])
  return out as T
}
const headerMoney = [
  'invoice_discount',
  'subtotal',
  'discount_total',
  'taxable_total',
  'vat_total',
  'rounding_adjustment',
  'grand_total',
  'amount_paid',
  'balance_due',
] as const
const itemMoney = [
  'quantity',
  'unit_price',
  'catalog_price',
  'line_discount',
  'invoice_discount',
  'tax_rate',
  'line_gross',
  'line_net',
  'line_vat',
  'line_total',
] as const
const paymentMoney = ['amount', 'tendered', 'change_given'] as const
const sessionMoney = ['opening_float', 'counted_cash', 'expected_cash', 'variance'] as const

const customerCols = 'id, business_id, name, mobile, email, vat_number, notes, is_active'
const saleCols =
  'id, business_id, branch_id, cashier_id, doc_type, invoice_number, original_sale_id, proforma_id, customer_id, customer_snapshot, status, invoice_discount, subtotal, discount_total, taxable_total, vat_total, rounding_adjustment, grand_total, amount_paid, balance_due, payment_status, notes, business_date, order_type, order_number, order_ref, void_reason, voided_at, created_at, public_token'
const itemCols =
  'id, line_no, product_id, variant_id, sku, name_en, name_ar, quantity, unit_price, catalog_price, price_includes_vat, line_discount, invoice_discount, tax_code, tax_rate, line_gross, line_net, line_vat, line_total, modifiers, note'
const paymentCols = 'id, method, amount, tendered, change_given, reference, received_at, receipt_id'
const sessionCols =
  'id, business_id, branch_id, opened_by, opened_at, opening_float, closed_at, counted_cash, expected_cash, variance, notes'
const proformaCols =
  'id, business_id, branch_id, number, status, customer_id, customer_snapshot, issue_date, valid_until, notes, invoice_discount, subtotal, discount_total, taxable_total, vat_total, grand_total, converted_sale_id, version, created_at'
const proformaItemCols =
  'id, line_no, product_id, variant_id, sku, name_en, name_ar, quantity, unit_price, price_includes_vat, line_discount, invoice_discount, tax_code, tax_rate, line_gross, line_net, line_vat, line_total, custom'
const proformaMoney = headerMoney.filter((k) => k !== 'rounding_adjustment' && k !== 'amount_paid' && k !== 'balance_due')

/** Escape a user search term for a PostgREST `or=(…ilike…)` filter. */
const likeTerm = (q: string) => q.replace(/[,()*%\\]/g, ' ').trim()

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------
export const salesService = {
  // Customers ---------------------------------------------------------------
  async customers(businessId: string, query = '', limit = 50): Promise<Customer[]> {
    let q = supabase.from('customers').select(customerCols).eq('business_id', businessId).order('name').limit(limit)
    const term = likeTerm(query)
    if (term) q = q.or(`name.ilike.*${term}*,mobile.ilike.*${term.replace(/\s/g, '')}*`)
    return ((await unwrap(q)) ?? []) as Customer[]
  },

  async customer(id: string): Promise<Customer> {
    return (await unwrap(supabase.from('customers').select(customerCols).eq('id', id).single())) as Customer
  },

  async saveCustomer(c: Partial<Customer> & { business_id: string; name: string }): Promise<string> {
    return unwrap(supabase.rpc('save_customer', { p: c }))
  },

  async customerBalances(businessId: string, ids?: string[]): Promise<Record<string, string>> {
    const rows = ((await unwrap(supabase.rpc('customer_balances', { p_business: businessId, p_customers: ids ?? null }))) ??
      []) as { customer_id: string; balance: string }[]
    return Object.fromEntries(rows.map((r) => [r.customer_id, r.balance]))
  },

  /** Balance, open invoices, account history and recent receipts of one customer. */
  async customerStatement(businessId: string, customerId: string, from?: string, to?: string): Promise<CustomerStatement> {
    return unwrap(
      supabase.rpc('customer_statement', {
        p_business: businessId,
        p_customer: customerId,
        p_from: from || null,
        p_to: to || null,
      }),
    ) as Promise<CustomerStatement>
  },

  /** Money received against the customer's credit; pays the oldest invoices first. */
  async receivePayment(p: {
    /** Generated once per payment form; a resubmit with the same key is not counted twice. */
    idempotency_key: string
    business_id: string
    branch_id: string
    customer_id: string
    method: PaymentMethod
    amount: string
    tendered?: string
    reference?: string
    notes?: string
    /** Lock the payment to these invoices (amounts must add up); omitted = oldest first. */
    allocations?: { sale_id: string; amount: string }[]
  }): Promise<CustomerReceiptResult> {
    return unwrap(
      supabase.rpc('receive_customer_payment', {
        p: { ...p, id: p.idempotency_key },
      }),
    ) as Promise<CustomerReceiptResult>
  },

  async voidReceipt(id: string, reason: string): Promise<void> {
    await unwrap(supabase.rpc('void_customer_receipt', { p_receipt: id, p_reason: reason }))
  },

  // Cash sessions ------------------------------------------------------------
  async openSession(userId: string, businessId: string, branchId: string): Promise<CashSession | null> {
    const row = await unwrap(
      supabase
        .from('cash_sessions')
        .select(sessionCols)
        .eq('business_id', businessId)
        .eq('branch_id', branchId)
        .eq('opened_by', userId)
        .is('closed_at', null)
        .maybeSingle(),
    )
    return row ? str(row as CashSession, sessionMoney) : null
  },

  async sessions(businessId: string, limit = 50): Promise<CashSession[]> {
    const rows = ((await unwrap(
      supabase
        .from('cash_sessions')
        .select(sessionCols)
        .eq('business_id', businessId)
        .order('opened_at', { ascending: false })
        .limit(limit),
    )) ?? []) as CashSession[]
    return rows.map((r) => str(r, sessionMoney))
  },

  async startSession(businessId: string, branchId: string, openingFloat: string): Promise<string> {
    return unwrap(
      supabase.rpc('open_cash_session', { p_business: businessId, p_branch: branchId, p_opening_float: openingFloat }),
    )
  },

  async sessionSummary(id: string): Promise<SessionSummary> {
    return unwrap(supabase.rpc('cash_session_summary', { p_session: id }))
  },

  async closeSession(id: string, counted: string, notes?: string): Promise<SessionSummary> {
    return unwrap(supabase.rpc('close_cash_session', { p_session: id, p_counted: counted, p_notes: notes ?? null }))
  },

  // Sales --------------------------------------------------------------------
  async createSale(p: SaleInput): Promise<SaleResult> {
    return unwrap(supabase.rpc('create_sale', { p }))
  },

  async voidSale(saleId: string, reason: string, idempotencyKey: string): Promise<SaleResult> {
    return unwrap(supabase.rpc('void_sale', { p: { sale_id: saleId, reason, idempotency_key: idempotencyKey } }))
  },

  /** What can still be returned (null without permission). */
  async returnable(saleId: string): Promise<{ open: string; lines: ReturnableLine[] } | null> {
    return unwrap(supabase.rpc('returnable_lines', { p_sale: saleId }))
  },

  async returnSale(p: ReturnInput): Promise<ReturnResult> {
    return unwrap(supabase.rpc('return_sale', { p }))
  },

  async sales(
    businessId: string,
    f: { from?: string; to?: string; query?: string; docType?: 'invoice' | 'credit_note'; customerId?: string } = {},
  ): Promise<SaleHeader[]> {
    let q = supabase
      .from('sales')
      .select(saleCols)
      .eq('business_id', businessId)
      .order('created_at', { ascending: false })
      .limit(200)
    if (f.from) q = q.gte('business_date', f.from)
    if (f.to) q = q.lte('business_date', f.to)
    if (f.docType) q = q.eq('doc_type', f.docType)
    if (f.customerId) q = q.eq('customer_id', f.customerId)
    const term = likeTerm(f.query ?? '')
    if (term) q = q.ilike('invoice_number', `%${term}%`)
    return (((await unwrap(q)) ?? []) as SaleHeader[]).map((r) => str(r, headerMoney))
  },

  /** Newest sales and credit notes (headers only), for the offline copy; `after` = only newer ones. */
  async recentSales(businessId: string, limit: number, after?: string): Promise<SaleHeader[]> {
    let q = supabase
      .from('sales')
      .select(saleCols)
      .eq('business_id', businessId)
      .order('created_at', { ascending: false })
      .limit(limit)
    if (after) q = q.gt('created_at', after)
    return (((await unwrap(q)) ?? []) as SaleHeader[]).map((r) => str(r, headerMoney))
  },

  /** Several sales with their lines and payments in one request (offline copy, read-only). */
  async saleDetails(ids: string[]): Promise<SaleDetail[]> {
    if (ids.length === 0) return []
    type Row = SaleHeader & { sale_items: SaleItem[]; sale_payments: (SalePayment & { receipt_id?: string | null })[] }
    const rows = ((await unwrap(
      supabase.from('sales').select(`${saleCols}, sale_items(${itemCols}), sale_payments(${paymentCols})`).in('id', ids),
    )) ?? []) as Row[]
    return rows.map(({ sale_items, sale_payments, ...h }) => {
      const pays = (sale_payments ?? []).map((p) => str(p, paymentMoney))
      return {
        header: str(h as SaleHeader, headerMoney),
        items: (sale_items ?? []).map((i) => str(i, itemMoney)).sort((a, b) => a.line_no - b.line_no),
        payments: pays.filter((p) => !p.receipt_id).sort((a, b) => a.received_at.localeCompare(b.received_at)),
        collected: pays
          .filter((p) => p.receipt_id)
          .reduce((s, p) => s.plus(p.amount), Money.zero())
          .toString(),
        creditNote: null,
        original: null,
        returns: [],
      }
    })
  },

  async sale(id: string): Promise<SaleDetail> {
    const header = str((await unwrap(supabase.from('sales').select(saleCols).eq('id', id).single())) as SaleHeader, headerMoney)
    const [items, payments, credit, original, returns] = await Promise.all([
      unwrap(supabase.from('sale_items').select(itemCols).eq('sale_id', id).order('line_no')),
      unwrap(supabase.from('sale_payments').select(paymentCols).eq('sale_id', id).order('received_at')),
      unwrap(
        supabase
          .from('sales')
          .select('id, invoice_number')
          .eq('original_sale_id', id)
          .eq('doc_type', 'credit_note')
          .eq('is_return', false)
          .maybeSingle(),
      ),
      header.original_sale_id
        ? unwrap(supabase.from('sales').select('id, invoice_number').eq('id', header.original_sale_id).maybeSingle())
        : Promise.resolve(null),
      unwrap(
        supabase
          .from('sales')
          .select('id, invoice_number, grand_total, balance_due')
          .eq('original_sale_id', id)
          .eq('is_return', true)
          .order('created_at'),
      ),
    ])
    const all = ((payments ?? []) as (SalePayment & { receipt_id?: string | null })[]).map((r) => str(r, paymentMoney))
    return {
      header,
      items: ((items ?? []) as SaleItem[]).map((r) => str(r, itemMoney)),
      payments: all.filter((p) => !p.receipt_id),
      collected: all
        .filter((p) => p.receipt_id)
        .reduce((s, p) => s.plus(p.amount), Money.zero())
        .toString(),
      creditNote: (credit as SaleDetail['creditNote']) ?? null,
      original: (original as SaleDetail['original']) ?? null,
      returns: ((returns ?? []) as NonNullable<SaleDetail['returns']>).map((r) => str(r, ['grand_total', 'balance_due'])),
    }
  },

  async summary(businessId: string, from: string, to: string, branchId?: string): Promise<SalesSummary> {
    return unwrap(supabase.rpc('sales_summary', { p_business: businessId, p_from: from, p_to: to, p_branch: branchId ?? null }))
  },

  async ownerDashboard(businessId: string, date?: string, branchId?: string): Promise<OwnerDashboard> {
    return unwrap(supabase.rpc('owner_dashboard', { p_business: businessId, p_date: date ?? null, p_branch: branchId ?? null }))
  },

  // Proformas ----------------------------------------------------------------
  async proformas(businessId: string, status?: ProformaStatus): Promise<ProformaHeader[]> {
    let q = supabase
      .from('proformas')
      .select(proformaCols)
      .eq('business_id', businessId)
      .order('created_at', { ascending: false })
      .limit(200)
    if (status) q = q.eq('status', status)
    return (((await unwrap(q)) ?? []) as ProformaHeader[]).map((r) => str(r, proformaMoney))
  },

  /** Newest proformas (headers only), for the offline copy; `after` = only newer ones. */
  async recentProformas(businessId: string, limit: number, after?: string): Promise<ProformaHeader[]> {
    let q = supabase
      .from('proformas')
      .select(proformaCols)
      .eq('business_id', businessId)
      .order('created_at', { ascending: false })
      .limit(limit)
    if (after) q = q.gt('created_at', after)
    return (((await unwrap(q)) ?? []) as ProformaHeader[]).map((r) => str(r, proformaMoney))
  },

  /** Several proformas with their lines in one request (offline copy, read-only). */
  async proformaDetails(ids: string[]): Promise<{ header: ProformaHeader; items: ProformaItem[] }[]> {
    if (ids.length === 0) return []
    type Row = ProformaHeader & { proforma_items: ProformaItem[] }
    const rows = ((await unwrap(
      supabase.from('proformas').select(`${proformaCols}, proforma_items(${proformaItemCols})`).in('id', ids),
    )) ?? []) as Row[]
    return rows.map(({ proforma_items, ...h }) => ({
      header: str(h as ProformaHeader, proformaMoney),
      items: (proforma_items ?? []).map((i) => str(i, itemMoney)).sort((a, b) => a.line_no - b.line_no),
    }))
  },

  async proforma(id: string): Promise<{ header: ProformaHeader; items: ProformaItem[] }> {
    const header = str(
      (await unwrap(supabase.from('proformas').select(proformaCols).eq('id', id).single())) as ProformaHeader,
      proformaMoney,
    )
    const items = ((await unwrap(
      supabase.from('proforma_items').select(proformaItemCols).eq('proforma_id', id).order('line_no'),
    )) ?? []) as ProformaItem[]
    return { header, items: items.map((r) => str(r, itemMoney)) }
  },

  async saveProforma(p: ProformaInput): Promise<{ id: string; number: string; version: number }> {
    return unwrap(supabase.rpc('save_proforma', { p }))
  },

  async setProformaStatus(id: string, status: Exclude<ProformaStatus, 'converted'>) {
    await unwrap(supabase.rpc('set_proforma_status', { p_proforma: id, p_status: status }))
  },

  // Business settings ---------------------------------------------------------
  /** 'ok' | 'invalid' | 'reserved' | 'taken' */
  async subdomainAvailable(businessId: string, subdomain: string): Promise<string> {
    return unwrap(supabase.rpc('subdomain_available', { p_business: businessId, p_subdomain: subdomain }))
  },

  async setSubdomain(businessId: string, subdomain: string | null): Promise<string | null> {
    return unwrap(supabase.rpc('set_business_subdomain', { p_business: businessId, p_subdomain: subdomain ?? '' }))
  },

  async business(businessId: string): Promise<BusinessProfile> {
    return (await unwrap(
      supabase
        .from('businesses')
        .select(
          'id, name_en, name_ar, legal_name, cr_number, vat_registered, vat_number, mobile, email, address, timezone, currency, settings, subdomain',
        )
        .eq('id', businessId)
        .single(),
    )) as BusinessProfile
  },

  async updateBusiness(
    businessId: string,
    fields: Pick<
      BusinessProfile,
      'name_en' | 'name_ar' | 'legal_name' | 'cr_number' | 'vat_registered' | 'vat_number' | 'mobile' | 'email' | 'address'
    >,
  ) {
    await unwrap(supabase.from('businesses').update(fields).eq('id', businessId))
  },

  /** Uploads a logo to "<business_id>/branding/logo-<id>.<ext>"; returns the object path. */
  async uploadLogo(businessId: string, file: File): Promise<string> {
    const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg'
    const path = `${businessId}/branding/logo-${crypto.randomUUID().slice(0, 8)}.${ext}`
    await unwrap(supabase.storage.from(ASSETS_BUCKET).upload(path, file, { contentType: file.type, upsert: false }))
    return path
  },

  /** Uploads the home-screen icon (a square PNG) next to the logo; returns the object path. */
  async uploadAppIcon(businessId: string, icon: Blob): Promise<string> {
    const path = `${businessId}/branding/icon-${crypto.randomUUID().slice(0, 8)}.png`
    await unwrap(supabase.storage.from(ASSETS_BUCKET).upload(path, icon, { contentType: 'image/png', upsert: false }))
    return path
  },

  /** The logo as a data URL, so printing never waits for a network image. */
  async logoDataUrl(path: string): Promise<string | null> {
    const { data, error } = await supabase.storage.from(ASSETS_BUCKET).download(path)
    if (error || !data) return null
    return new Promise((resolve) => {
      const reader = new FileReader()
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null)
      reader.onerror = () => resolve(null)
      reader.readAsDataURL(data)
    })
  },

  async updateSettings(businessId: string, settings: BusinessSettings): Promise<BusinessSettings> {
    return unwrap(supabase.rpc('update_business_settings', { p_business: businessId, p_settings: settings }))
  },

  async numbering(businessId: string): Promise<NumberingSetting[]> {
    return ((await unwrap(
      supabase
        .from('numbering_settings')
        .select('doc_type, template, scope, reset, start_value')
        .eq('business_id', businessId)
        .order('doc_type'),
    )) ?? []) as NumberingSetting[]
  },

  async updateNumbering(businessId: string, n: NumberingSetting) {
    const { doc_type, ...fields } = n
    await unwrap(supabase.from('numbering_settings').update(fields).eq('business_id', businessId).eq('doc_type', doc_type))
  },
}
