import { safeLayout, type InvoiceLayout } from './invoiceLayout'
import type { OrderType } from './menu'
import { Money } from './money'
import type {
  BusinessProfile,
  CustomerReceipt,
  InvoiceTemplate,
  PaymentMethod,
  ProformaHeader,
  ProformaItem,
  ReceiptPaper,
  SaleDetail,
} from '../data/api/sales'
import type { SupplierPaymentVoucher } from '../data/api/purchasing'

/**
 * Print model for receipts (80 / 58 mm) and A4 invoices. Documents are English; they add Arabic
 * when the business turns on "Arabic on documents". Codes and amounts use Western digits
 * (docs/TAX_INVOICING.md §5).
 */
export interface ReceiptModel {
  kind: 'tax_invoice' | 'invoice' | 'credit_note' | 'proforma'
  validUntil: string | null
  number: string
  issuedAt: string
  originalNumber: string | null
  voided: boolean
  /** Restaurant: the order number called out, printed large. */
  order?: { number: string; type: OrderType | null; ref: string | null } | null
  seller: {
    name_en: string
    name_ar: string | null
    legal_name: string | null
    vat_number: string | null
    cr_number: string | null
    address: string
    mobile: string
    branch: string
    /** Print Arabic beside English (business setting documents_arabic). */
    arabic: boolean
  }
  customer: { name: string; mobile: string | null; vat_number: string | null } | null
  lines: {
    no: number
    name_en: string
    name_ar: string | null
    sku: string
    qty: string
    unit_price: string
    discount: string
    net: string
    vat: string
    rate: string
    total: string
  }[]
  vatBreakdown: { rate: string; taxable: string; vat: string }[]
  totals: { subtotal: string; discount: string; taxable: string; vat: string; rounding: string; total: string }
  payments: { method: PaymentMethod; amount: string }[]
  tendered: string | null
  change: string
  paid: string
  balanceDue: string
  footer_en: string
  footer_ar: string
  showSku: boolean
  paper: ReceiptPaper
  /** Business logo as a data URL; filled in by the print view. */
  logo: string | null
  showLogoOnReceipt: boolean
  template: InvoiceTemplate
  /** The business's own A4 layout; null prints the design's layout. */
  layout: InvoiceLayout | null
  accent: string
  terms_en: string
  terms_ar: string
  /** Public QR token of the sale (null for proformas). */
  publicToken: string | null
  showQr: boolean
  /** QR image as a data URL; filled in by the print view. */
  qr: string | null
}

export const DEFAULT_ACCENT = '#0f766e'
const TEMPLATES: InvoiceTemplate[] = ['classic', 'modern', 'minimal']
/** Only a 6-digit hex colour reaches inline styles. */
export const safeAccent = (v: unknown) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : DEFAULT_ACCENT)
export const safeTemplate = (v: unknown): InvoiceTemplate =>
  TEMPLATES.includes(v as InvoiceTemplate) ? (v as InvoiceTemplate) : 'classic'

const abs = (v: string | number) => {
  const s = String(v)
  return s.startsWith('-') ? s.slice(1) : s
}
/** Amounts print with exactly 3 decimals (OMR baisa); the API may send "14.5" or "2". */
const m = (v: string | number | null | undefined) => Money.of(abs(String(v ?? '0'))).toString()
/** Quantities print without trailing zeros: "2.000" → "2", "0.750" → "0.75". */
export const qtyText = (v: string) =>
  abs(v)
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '')

export function buildReceipt(detail: SaleDetail, business: BusinessProfile, branchName: string): ReceiptModel {
  const h = detail.header
  const credit = h.doc_type === 'credit_note'
  const byRate = new Map<string, { taxable: Money; vat: Money }>()
  for (const it of detail.items) {
    const rate =
      Money.of(it.tax_rate)
        .toString()
        .replace(/\.?0+$/, '') || '0'
    const cur = byRate.get(rate) ?? { taxable: Money.zero(), vat: Money.zero() }
    byRate.set(rate, { taxable: cur.taxable.plus(abs(it.line_net)), vat: cur.vat.plus(abs(it.line_vat)) })
  }
  const cash = detail.payments.filter((p) => p.method === 'cash')
  const tendered = cash.some((p) => p.tendered)
    ? cash.reduce((s, p) => s.plus(p.tendered ?? p.amount), Money.zero()).toString()
    : null
  const change = detail.payments.reduce((s, p) => s.plus(p.change_given), Money.zero()).toString()
  const settings = business.settings ?? {}

  return {
    kind: credit ? 'credit_note' : business.vat_registered ? 'tax_invoice' : 'invoice',
    number: h.invoice_number,
    validUntil: null,
    issuedAt: h.created_at,
    originalNumber: detail.original?.invoice_number ?? null,
    voided: h.status === 'voided',
    order: h.order_number ? { number: h.order_number, type: h.order_type ?? null, ref: h.order_ref ?? null } : null,
    seller: sellerOf(business, branchName),
    customer: h.customer_snapshot
      ? { name: h.customer_snapshot.name, mobile: h.customer_snapshot.mobile, vat_number: h.customer_snapshot.vat_number }
      : null,
    lines: detail.items.map((it) => ({
      no: it.line_no,
      name_en: it.name_en,
      name_ar: it.name_ar,
      sku: it.sku,
      qty: qtyText(it.quantity),
      unit_price: m(it.unit_price),
      discount: Money.of(m(it.line_discount)).plus(m(it.invoice_discount)).toString(),
      net: m(it.line_net),
      vat: m(it.line_vat),
      rate:
        Money.of(it.tax_rate)
          .toString()
          .replace(/\.?0+$/, '') || '0',
      total: m(it.line_total),
    })),
    vatBreakdown: [...byRate.entries()]
      .sort(([a], [b]) => Number(b) - Number(a))
      .map(([rate, v]) => ({ rate, taxable: v.taxable.toString(), vat: v.vat.toString() })),
    totals: {
      subtotal: m(h.subtotal),
      discount: m(h.discount_total),
      taxable: m(h.taxable_total),
      vat: m(h.vat_total),
      rounding: Money.of(String(h.rounding_adjustment ?? '0')).toString(),
      total: m(h.grand_total),
    },
    payments: detail.payments.map((p) => ({ method: p.method, amount: m(p.amount) })),
    tendered,
    change,
    paid: m(h.amount_paid),
    balanceDue: m(h.balance_due),
    footer_en: String(settings.receipt_footer_en ?? ''),
    footer_ar: String(settings.receipt_footer_ar ?? ''),
    showSku: settings.receipt_show_sku === true,
    paper: (settings.receipt_paper as ReceiptPaper | undefined) ?? '80mm',
    logo: null,
    showLogoOnReceipt: settings.receipt_show_logo !== false,
    template: safeTemplate(settings.invoice_template),
    accent: safeAccent(settings.invoice_accent),
    layout: safeLayout(settings.invoice_layout),
    terms_en: String(settings.invoice_terms_en ?? ''),
    terms_ar: String(settings.invoice_terms_ar ?? ''),
    publicToken: h.public_token ?? null,
    showQr: settings.invoice_qr !== false,
    qr: null,
  }
}

/** Branch names print in both languages. */
/** Branch name for a document: English, with the Arabic name added when Arabic is on. */
export const branchLabel = (b: { name_en: string; name_ar: string | null }, arabic = false) =>
  arabic && b.name_ar && b.name_ar !== b.name_en ? `${b.name_en} · ${b.name_ar}` : b.name_en

/** Proformas print with the same layout (no payments). */
export function buildProformaReceipt(
  header: ProformaHeader,
  items: ProformaItem[],
  business: BusinessProfile,
  branchName: string,
): ReceiptModel {
  const asSale: SaleDetail = {
    header: {
      ...header,
      cashier_id: '',
      doc_type: 'invoice',
      invoice_number: header.number,
      original_sale_id: null,
      proforma_id: null,
      status: 'finalized',
      rounding_adjustment: '0.000',
      amount_paid: '0.000',
      balance_due: header.grand_total,
      payment_status: 'unpaid',
      business_date: header.issue_date,
      void_reason: null,
      voided_at: null,
    },
    items: items.map((i) => ({ ...i, product_id: i.product_id ?? '', sku: i.sku ?? '', catalog_price: i.unit_price })),
    payments: [],
    creditNote: null,
    original: null,
  }
  return {
    ...buildReceipt(asSale, business, branchName),
    kind: 'proforma',
    validUntil: header.valid_until,
    voided: header.status === 'cancelled',
    balanceDue: '0.000',
    paid: '0.000',
    paper: 'a4',
    publicToken: null,
  }
}

/** Date and time in the business timezone, Western digits (e.g. 25/12/2026 14:05). */
export function receiptDate(iso: string, timeZone = 'Asia/Muscat'): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
    .format(new Date(iso))
    .replace(',', '')
}

/** Arabic on documents is off unless the business turns it on. */
export const arabicDocs = (settings: BusinessProfile['settings'] | null | undefined) => settings?.documents_arabic === true

/** The seller block printed on every document. */
export function sellerOf(business: BusinessProfile, branchName: string): ReceiptModel['seller'] {
  return {
    name_en: business.name_en,
    name_ar: business.name_ar,
    legal_name: business.legal_name,
    vat_number: business.vat_registered ? business.vat_number : null,
    cr_number: business.cr_number,
    address: [business.address?.line1, business.address?.city].filter(Boolean).join(', '),
    mobile: business.mobile,
    branch: branchName,
    arabic: arabicDocs(business.settings),
  }
}

/** A payment received against a customer's credit (RCV-…), printed for the customer. */
export interface PaymentReceiptModel {
  number: string
  issuedAt: string
  voided: boolean
  seller: ReceiptModel['seller']
  customer: { name: string; mobile: string | null }
  method: PaymentMethod
  amount: string
  reference: string | null
  allocations: { invoice_number: string; amount: string }[]
  /** Balance still owed after this payment (null when unknown, e.g. a reprint). */
  balance: string | null
  paper: ReceiptPaper
  logo: string | null
  showLogo: boolean
}

export function buildPaymentReceipt(
  receipt: Pick<CustomerReceipt, 'number' | 'created_at' | 'status' | 'method' | 'amount' | 'reference' | 'allocations'>,
  customer: { name: string; mobile: string | null },
  business: BusinessProfile,
  branchName: string,
  balance: string | null,
): PaymentReceiptModel {
  const settings = business.settings ?? {}
  return {
    number: receipt.number,
    issuedAt: receipt.created_at,
    voided: receipt.status === 'voided',
    seller: sellerOf(business, branchName),
    customer,
    method: receipt.method,
    amount: m(receipt.amount),
    reference: receipt.reference,
    allocations: receipt.allocations.map((a) => ({ invoice_number: a.invoice_number, amount: m(a.amount) })),
    balance: balance === null ? null : Money.of(String(balance)).toString(),
    paper: (settings.receipt_paper as ReceiptPaper | undefined) ?? '80mm',
    logo: null,
    showLogo: settings.receipt_show_logo !== false,
  }
}

/** A payment made to a supplier (PV-…), printed as a payment voucher. */
export interface PaymentVoucherModel {
  number: string
  /** Payment date, YYYY-MM-DD. */
  paidAt: string
  seller: ReceiptModel['seller']
  supplier: { name: string; mobile: string | null; vat_number: string | null }
  method: SupplierPaymentVoucher['method']
  amount: string
  reference: string | null
  notes: string | null
  against: { number: string | null; supplier_invoice_no: string | null } | null
  /** Still owed to the supplier (shown right after the payment is recorded). */
  balance: string | null
  paper: ReceiptPaper
  logo: string | null
  showLogo: boolean
}

export function buildPaymentVoucher(
  v: SupplierPaymentVoucher,
  business: BusinessProfile,
  showBalance: boolean,
): PaymentVoucherModel {
  const settings = business.settings ?? {}
  return {
    number: v.number,
    paidAt: v.paid_at,
    seller: sellerOf(business, ''),
    supplier: { name: v.supplier.name, mobile: v.supplier.mobile, vat_number: v.supplier.vat_number },
    method: v.method,
    amount: m(v.amount),
    reference: v.reference,
    notes: v.notes,
    against: v.purchase,
    balance: showBalance && v.balance !== null ? Money.of(String(v.balance)).toString() : null,
    paper: (settings.receipt_paper as ReceiptPaper | undefined) ?? '80mm',
    logo: null,
    showLogo: settings.receipt_show_logo !== false,
  }
}

export type StatementEntryKind =
  'invoice' | 'credit_note' | 'receipt' | 'receipt_void' | 'purchase' | 'purchase_return' | 'payment'

/** Statement of account (customer or supplier) for a period, printed on A4. */
export interface StatementModel {
  party: 'customer' | 'supplier'
  seller: ReceiptModel['seller']
  name: string
  mobile: string | null
  vat_number: string | null
  from: string | null
  to: string
  opening: string
  closing: string
  issuedAt: string
  entries: {
    date: string
    kind: StatementEntryKind
    number: string
    note: string | null
    debit: string | null
    credit: string | null
    balance: string
  }[]
  logo: string | null
}

export function buildStatement(
  party: StatementModel['party'],
  counterparty: { name: string; mobile: string | null; vat_number: string | null },
  data: {
    period: { from: string | null; to: string; opening: string; closing: string }
    entries: {
      date: string
      kind: string
      number: string
      note: string | null
      debit: string | null
      credit: string | null
      balance: string
    }[]
  },
  business: BusinessProfile,
  issuedAt: string,
): StatementModel {
  const opt = (v: string | null) => (v === null ? null : m(v))
  return {
    party,
    seller: sellerOf(business, ''),
    name: counterparty.name,
    mobile: counterparty.mobile,
    vat_number: counterparty.vat_number,
    from: data.period.from,
    to: data.period.to,
    opening: Money.of(String(data.period.opening)).toString(),
    closing: Money.of(String(data.period.closing)).toString(),
    issuedAt,
    entries: data.entries.map((e) => ({
      date: e.date,
      kind: e.kind as StatementEntryKind,
      number: e.number,
      // Payment methods are codes; only free-text notes print.
      note: e.kind === 'receipt' || e.kind === 'payment' ? null : e.note,
      debit: opt(e.debit),
      credit: opt(e.credit),
      balance: Money.of(String(e.balance)).toString(),
    })),
    logo: null,
  }
}
