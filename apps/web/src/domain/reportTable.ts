import type { ProfitAndLoss, ReportRow, TableKind, VatSummary } from '../data/api/reports'

export type ColumnType = 'text' | 'code' | 'money' | 'qty' | 'int'

export interface Column {
  key: string
  /** i18n key under reports.col.* */
  label: string
  type: ColumnType
  /** Shown only when the report includes cost and profit. */
  financial?: boolean
}

const money = (key: string, financial?: boolean): Column => ({ key, label: key, type: 'money', financial })

/** Columns of each table report, in order. The name column is picked by language at display time. */
export const REPORT_COLUMNS: Record<TableKind, Column[]> = {
  sales_by_day: [
    { key: 'period', label: 'date', type: 'code' },
    { key: 'invoices', label: 'invoices', type: 'int' },
    money('returns'),
    money('net'),
    money('vat'),
    money('total'),
  ],
  sales_by_month: [
    { key: 'period', label: 'month', type: 'code' },
    { key: 'invoices', label: 'invoices', type: 'int' },
    money('returns'),
    money('net'),
    money('vat'),
    money('total'),
  ],
  sales_by_cashier: [
    { key: 'name', label: 'cashier', type: 'text' },
    { key: 'invoices', label: 'invoices', type: 'int' },
    money('net'),
    money('vat'),
    money('total'),
  ],
  sales_by_product: [
    { key: 'sku', label: 'sku', type: 'code' },
    { key: 'name_en', label: 'item', type: 'text' },
    { key: 'quantity', label: 'quantity', type: 'qty' },
    money('net'),
    money('vat'),
    money('total'),
    money('cost', true),
    money('profit', true),
  ],
  sales_by_category: [
    { key: 'name_en', label: 'category', type: 'text' },
    { key: 'quantity', label: 'quantity', type: 'qty' },
    money('net'),
    money('vat'),
    money('total'),
    money('cost', true),
    money('profit', true),
  ],
  payments_by_method: [
    { key: 'method', label: 'method', type: 'text' },
    { key: 'count', label: 'count', type: 'int' },
    money('received'),
    money('refunded'),
    money('net'),
  ],
  purchases_by_vendor: [
    { key: 'name', label: 'supplier', type: 'text' },
    { key: 'vat_number', label: 'vatNumber', type: 'code' },
    { key: 'invoices', label: 'invoices', type: 'int' },
    money('net'),
    money('vat'),
    money('total'),
    money('returns'),
  ],
  purchase_register: [
    { key: 'date', label: 'date', type: 'code' },
    { key: 'kind', label: 'document', type: 'text' },
    { key: 'number', label: 'number', type: 'code' },
    { key: 'supplier', label: 'supplier', type: 'text' },
    { key: 'vat_number', label: 'vatNumber', type: 'code' },
    { key: 'supplier_invoice_no', label: 'supplierInvoice', type: 'code' },
    money('net'),
    money('vat'),
    money('total'),
  ],
  expenses_by_category: [
    { key: 'name_en', label: 'category', type: 'text' },
    { key: 'type', label: 'type', type: 'text' },
    { key: 'bills', label: 'bills', type: 'int' },
    money('net'),
    money('vat'),
    money('total'),
  ],
}

export const columnsFor = (kind: TableKind, financial: boolean) => REPORT_COLUMNS[kind].filter((c) => financial || !c.financial)

/** Sum of the money / count columns, in whole baisa (no floating point). */
export function totals(rows: ReportRow[], columns: Column[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const c of columns) {
    if (c.type !== 'money' && c.type !== 'int' && c.type !== 'qty') continue
    let sum = 0n
    for (const r of rows) sum += toThousandths(r[c.key])
    out[c.key] = c.type === 'int' ? (sum / 1000n).toString() : fromThousandths(sum)
  }
  return out
}

function toThousandths(v: string | number | null | undefined): bigint {
  if (v === null || v === undefined || v === '') return 0n
  if (typeof v === 'number') return BigInt(v) * 1000n
  const neg = v.startsWith('-')
  const [i, f = ''] = (neg ? v.slice(1) : v).split('.')
  const n = BigInt(i || '0') * 1000n + BigInt((f + '000').slice(0, 3))
  return neg ? -n : n
}

function fromThousandths(n: bigint): string {
  const neg = n < 0n
  const a = neg ? -n : n
  return `${neg ? '-' : ''}${a / 1000n}.${(a % 1000n).toString().padStart(3, '0')}`
}

const cell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** CSV with a header row (labels as given) and a totals row when there is anything to total. */
export function reportCsv(
  rows: ReportRow[],
  columns: Column[],
  label: (c: Column) => string,
  value: (c: Column, r: ReportRow) => string | number | null = (c, r) => r[c.key],
  totalLabel = 'Total',
): string {
  const lines = [columns.map((c) => cell(label(c))).join(',')]
  for (const r of rows) lines.push(columns.map((c) => cell(value(c, r))).join(','))
  const t = totals(rows, columns)
  if (rows.length > 0 && Object.keys(t).length > 0) {
    lines.push(columns.map((c, i) => cell(i === 0 ? totalLabel : (t[c.key] ?? ''))).join(','))
  }
  return lines.join('\r\n')
}

/** The VAT summary as CSV rows: output by rate, then input and net. */
export function vatCsv(s: VatSummary, l: (k: string) => string): string {
  const lines = [[l('section'), l('rate'), l('taxable'), l('vat')].map(cell).join(',')]
  for (const o of s.output) lines.push([l('outputVat'), `${o.rate}%`, o.taxable, o.vat].map(cell).join(','))
  lines.push([l('outputVat'), '', '', s.output_vat].map(cell).join(','))
  lines.push([l('inputVat'), '', s.input_net, s.input_vat].map(cell).join(','))
  lines.push([l('netVat'), '', '', s.net_vat].map(cell).join(','))
  return lines.join('\r\n')
}

/** Profit and loss as CSV: sales, cost of sales, gross profit, each expense, net profit. */
export function profitCsv(p: ProfitAndLoss, l: (k: string) => string, name: (en: string, ar: string | null) => string): string {
  const row = (a: string, b: string) => [a, b].map(cell).join(',')
  return [
    row(l('line'), l('amount')),
    row(l('sales'), p.sales),
    row(l('costOfSales'), p.cost_of_sales),
    row(l('grossProfit'), p.gross_profit),
    ...p.expenses.map((e) => row(name(e.name_en, e.name_ar), e.amount)),
    row(l('expensesTotal'), p.expenses_total),
    row(l('netProfit'), p.net_profit),
  ].join('\r\n')
}
