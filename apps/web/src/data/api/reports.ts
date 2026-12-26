import { AppError } from './errors'
import { unwrap } from './services'
import { supabase } from './supabaseClient'

export const REPORT_KINDS = [
  'sales_by_day',
  'sales_by_month',
  'sales_by_cashier',
  'sales_by_product',
  'sales_by_category',
  'payments_by_method',
  'purchases_by_vendor',
  'purchase_register',
  'vat_summary',
  'expenses_by_category',
  'profit_and_loss',
] as const
export type ReportKind = (typeof REPORT_KINDS)[number]

/** Reports open to holders of report.financial only (purchases, VAT). */
export const FINANCIAL_KINDS: ReportKind[] = [
  'purchases_by_vendor',
  'purchase_register',
  'vat_summary',
  'expenses_by_category',
  'profit_and_loss',
]

/** Reports that make sense without sales made in the app (Simple accounts). */
export const SIMPLE_KINDS: ReportKind[] = [
  'profit_and_loss',
  'expenses_by_category',
  'sales_by_day',
  'sales_by_month',
  'payments_by_method',
  'purchases_by_vendor',
  'purchase_register',
  'vat_summary',
]

/** Reports shown as a summary rather than a table. */
export type SummaryKind = 'vat_summary' | 'profit_and_loss'
export type TableKind = Exclude<ReportKind, SummaryKind>

export interface ProfitAndLoss {
  sales: string
  cost_of_sales: string
  gross_profit: string
  expenses: { category_id: string; code: string | null; name_en: string; name_ar: string | null; amount: string }[]
  expenses_total: string
  net_profit: string
}

export type ReportRow = Record<string, string | number | null>

export interface VatSummary {
  output: { tax_code: string; rate: string; taxable: string; vat: string }[]
  output_vat: string
  input_net: string
  input_vat: string
  net_vat: string
}

export interface ReportResult {
  kind: ReportKind
  from: string
  to: string
  rows?: ReportRow[]
  summary?: VatSummary | ProfitAndLoss
  /** Cost and profit columns are present (report.financial). */
  financial?: boolean
}

export const reportService = {
  async run(businessId: string, kind: ReportKind, from: string, to: string, branchId?: string): Promise<ReportResult> {
    const r = (await unwrap(
      supabase.rpc('business_report', {
        p_business: businessId,
        p_kind: kind,
        p_from: from,
        p_to: to,
        p_branch: branchId ?? null,
      }),
    )) as ReportResult & { error?: string }
    if (r.error) throw new AppError(r.error)
    return r
  },
}
