import { Money } from '../../domain/money'
import { unwrap } from './services'
import { supabase } from './supabaseClient'

/**
 * Simple accounts: bills (supplier invoices without product lines), expense categories and
 * typed daily sales totals. See supabase/migrations/20261231000027_simple_accounts.sql.
 */
export type CategoryKind = 'cost_of_sales' | 'expense'

export interface ExpenseCategory {
  id: string
  /** null for the built-in categories every business gets. */
  business_id: string | null
  code: string | null
  name_en: string
  name_ar: string | null
  kind: CategoryKind
  sort: number
  is_active: boolean
}

export type BillMethod = 'cash' | 'card' | 'bank_transfer' | 'cheque'

export interface Bill {
  id: string
  branch_id: string
  supplier_id: string
  number: string | null
  status: 'posted' | 'cancelled' | 'draft'
  supplier_invoice_no: string | null
  invoice_date: string
  category_id: string | null
  description: string | null
  subtotal: string
  vat_total: string
  grand_total: string
  created_at: string
  /** How it was paid when it was entered, if it was paid then. */
  paid_method: BillMethod | null
}

export interface BillInput {
  /** Saved on the supplier when it has no VAT number yet; needed when the bill has VAT. */
  supplier_vat_number?: string
  business_id: string
  branch_id: string
  supplier_id?: string
  supplier_name?: string
  invoice_date: string
  supplier_invoice_no?: string
  category_id: string
  description?: string
  net: string
  vat?: string
  idempotency_key: string
  paid?: { method: BillMethod; reference?: string }
}

export interface DailySales {
  id: string
  branch_id: string
  business_date: string
  cash: string
  card: string
  bank_transfer: string
  credit: string
  total: string
  vat: string
  notes: string | null
  version: number
}

export interface DailySalesInput {
  business_id: string
  branch_id: string
  business_date: string
  cash: string
  card: string
  bank_transfer: string
  credit: string
  vat?: string
  notes?: string
  version?: number
}

const money = (v: unknown) => Money.of(String(v ?? 0)).toString()

const billCols =
  'id, branch_id, supplier_id, number, status, supplier_invoice_no, invoice_date, category_id, description, subtotal, vat_total, grand_total, created_at'
const dayCols = 'id, branch_id, business_date, cash, card, bank_transfer, credit, total, vat, notes, version'

export const accountsService = {
  async categories(businessId: string): Promise<ExpenseCategory[]> {
    const rows = (await unwrap(
      supabase
        .from('expense_categories')
        .select('id, business_id, code, name_en, name_ar, kind, sort, is_active')
        .or(`business_id.is.null,business_id.eq.${businessId}`)
        .order('sort')
        .order('name_en'),
    )) as ExpenseCategory[] | null
    return rows ?? []
  },

  async saveCategory(p: {
    business_id: string
    id?: string
    name_en: string
    kind: CategoryKind
    is_active?: boolean
  }): Promise<string> {
    return unwrap(supabase.rpc('save_expense_category', { p }))
  },

  async bills(businessId: string, from: string, to: string): Promise<Bill[]> {
    const rows = ((await unwrap(
      supabase
        .from('purchases')
        .select(billCols)
        .eq('business_id', businessId)
        .eq('kind', 'bill')
        .gte('invoice_date', from)
        .lte('invoice_date', to)
        .order('invoice_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(500),
    )) ?? []) as Omit<Bill, 'paid_method'>[]
    const ids = rows.map((r) => r.id)
    const paid = new Map<string, BillMethod>()
    if (ids.length > 0) {
      const pays = ((await unwrap(
        supabase.from('supplier_payments').select('purchase_id, method').eq('from_bill', true).in('purchase_id', ids),
      )) ?? []) as { purchase_id: string; method: BillMethod }[]
      for (const p of pays) paid.set(p.purchase_id, p.method)
    }
    return rows.map((r) => ({
      ...r,
      subtotal: money(r.subtotal),
      vat_total: money(r.vat_total),
      grand_total: money(r.grand_total),
      paid_method: paid.get(r.id) ?? null,
    }))
  },

  async saveBill(p: BillInput): Promise<{ id: string; number: string; total: string; replayed: boolean }> {
    return unwrap(supabase.rpc('save_bill', { p }))
  },

  async voidBill(id: string, reason: string): Promise<void> {
    await unwrap(supabase.rpc('void_bill', { p_purchase: id, p_reason: reason }))
  },

  async dailySales(businessId: string, from: string, to: string, branchId?: string): Promise<DailySales[]> {
    let q = supabase
      .from('daily_sales')
      .select(dayCols)
      .eq('business_id', businessId)
      .gte('business_date', from)
      .lte('business_date', to)
      .order('business_date', { ascending: false })
    if (branchId) q = q.eq('branch_id', branchId)
    const rows = ((await unwrap(q)) ?? []) as DailySales[]
    return rows.map((r) => ({
      ...r,
      cash: money(r.cash),
      card: money(r.card),
      bank_transfer: money(r.bank_transfer),
      credit: money(r.credit),
      total: money(r.total),
      vat: money(r.vat),
    }))
  },

  async saveDailySales(p: DailySalesInput): Promise<{ id: string | null; version: number | null }> {
    return unwrap(supabase.rpc('save_daily_sales', { p }))
  },
}
