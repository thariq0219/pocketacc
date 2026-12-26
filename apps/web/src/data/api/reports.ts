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
] as const
export type ReportKind = (typeof REPORT_KINDS)[number]

/** Reports open to holders of report.financial only (purchases, VAT). */
export const FINANCIAL_KINDS: ReportKind[] = ['purchases_by_vendor', 'purchase_register', 'vat_summary']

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
  summary?: VatSummary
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
