import { describe, expect, it } from 'vitest'
import type { BusinessProfile, SaleDetail } from '../data/api/sales'
import {
  branchLabel,
  buildPaymentReceipt,
  buildProformaReceipt,
  buildReceipt,
  buildStatement,
  qtyText,
  receiptDate,
  safeAccent,
  safeTemplate,
} from './receipt'

const business: BusinessProfile = {
  id: 'b',
  name_en: 'Gulf Mobiles',
  name_ar: 'الخليج للهواتف',
  legal_name: 'Gulf Mobiles LLC',
  cr_number: '1234567',
  vat_registered: true,
  vat_number: 'OM1100223344',
  mobile: '+96891234567',
  email: 'shop@example.test',
  address: { line1: 'Way 123', city: 'Muscat' },
  timezone: 'Asia/Muscat',
  currency: 'OMR',
  settings: { receipt_paper: '58mm', receipt_footer_ar: 'شكراً', receipt_show_sku: true },
}

const item = (over: Partial<SaleDetail['items'][number]> = {}): SaleDetail['items'][number] => ({
  id: 'i1',
  line_no: 1,
  product_id: 'p',
  variant_id: null,
  sku: 'IPH',
  name_en: 'Phone',
  name_ar: 'هاتف',
  quantity: '2.000',
  unit_price: '1.050',
  catalog_price: '1.050',
  price_includes_vat: true,
  line_discount: '0.000',
  invoice_discount: '0.000',
  tax_code: 'STD',
  tax_rate: '5.000',
  line_gross: '2.100',
  line_net: '2.000',
  line_vat: '0.100',
  line_total: '2.100',
  ...over,
})

const detail = (over: Partial<SaleDetail['header']> = {}): SaleDetail => ({
  header: {
    id: 's',
    business_id: 'b',
    branch_id: 'br',
    cashier_id: 'u',
    doc_type: 'invoice',
    invoice_number: 'INV-2026-000001',
    original_sale_id: null,
    proforma_id: null,
    customer_id: null,
    customer_snapshot: { name: 'Ahmed', mobile: '+96899112233', vat_number: null },
    status: 'finalized',
    invoice_discount: '0.000',
    subtotal: '5.100',
    discount_total: '0.000',
    taxable_total: '5.000',
    vat_total: '0.100',
    rounding_adjustment: '0.000',
    grand_total: '5.100',
    amount_paid: '5.100',
    balance_due: '0.000',
    payment_status: 'paid',
    notes: null,
    business_date: '2026-12-25',
    void_reason: null,
    voided_at: null,
    created_at: '2026-12-25T10:05:00Z',
    ...over,
  },
  items: [
    item(),
    item({
      id: 'i2',
      line_no: 2,
      tax_rate: '0.000',
      tax_code: 'ZERO',
      line_net: '3.000',
      line_vat: '0.000',
      line_total: '3.000',
      quantity: '0.750',
    }),
  ],
  payments: [
    { id: 'p1', method: 'cash', amount: '5.100', tendered: '10.000', change_given: '4.900', reference: null, received_at: '' },
  ],
  creditNote: null,
  original: null,
})

describe('buildReceipt', () => {
  it('builds a bilingual tax invoice with a VAT breakdown per rate', () => {
    const r = buildReceipt(detail(), business, 'Main')
    expect(r.kind).toBe('tax_invoice')
    expect(r.seller).toMatchObject({ vat_number: 'OM1100223344', address: 'Way 123, Muscat', branch: 'Main' })
    expect(r.vatBreakdown).toEqual([
      { rate: '5', taxable: '2.000', vat: '0.100' },
      { rate: '0', taxable: '3.000', vat: '0.000' },
    ])
    expect(r.lines.map((l) => l.qty)).toEqual(['2', '0.75'])
    expect(r).toMatchObject({ tendered: '10.000', change: '4.900', paper: '58mm', showSku: true, footer_ar: 'شكراً' })
  })

  it('prints credit notes with positive amounts and the original invoice', () => {
    const d = detail({ doc_type: 'credit_note', invoice_number: 'CN-2026-00001', grand_total: '-5.100', amount_paid: '-5.100' })
    d.items = d.items.map((i) => ({
      ...i,
      quantity: `-${i.quantity}`,
      line_total: `-${i.line_total}`,
      line_net: `-${i.line_net}`,
    }))
    d.original = { id: 's0', invoice_number: 'INV-2026-000001' }
    const r = buildReceipt(d, business, 'Main')
    expect(r.kind).toBe('credit_note')
    expect(r.originalNumber).toBe('INV-2026-000001')
    expect(r.totals.total).toBe('5.100')
    expect(r.lines[0]).toMatchObject({ qty: '2', total: '2.100', net: '2.000' })
  })

  it('a business without VAT registration prints a plain invoice without a VAT number', () => {
    const r = buildReceipt(detail(), { ...business, vat_registered: false, settings: {} }, 'Main')
    expect(r.kind).toBe('invoice')
    expect(r.seller.vat_number).toBeNull()
    expect(r.paper).toBe('80mm')
  })

  it('proformas use the A4 layout and keep validity', () => {
    const d = detail()
    const r = buildProformaReceipt(
      {
        ...d.header,
        number: 'PF-2026-00001',
        status: 'sent',
        issue_date: '2026-12-25',
        valid_until: '2027-01-10',
        converted_sale_id: null,
        version: 1,
      },
      d.items.map((i) => ({ ...i, custom: false })),
      business,
      'Main',
    )
    expect(r).toMatchObject({ kind: 'proforma', number: 'PF-2026-00001', validUntil: '2027-01-10', paper: 'a4', payments: [] })
  })
})

describe('formatting', () => {
  it('trims quantities and prints Muscat time with Western digits', () => {
    expect(qtyText('10.000')).toBe('10')
    expect(qtyText('-1.500')).toBe('1.5')
    expect(receiptDate('2026-12-25T10:05:00Z')).toBe('25/12/2026 14:05')
  })
})

describe('receipt edge cases', () => {
  it('handles no customer, no cash, English footer and missing Arabic names', () => {
    const d = detail({ customer_snapshot: null })
    d.payments = [
      { id: 'p', method: 'card', amount: '5.100', tendered: null, change_given: '0.000', reference: 'A1', received_at: '' },
    ]
    const r = buildReceipt(d, { ...business, address: {}, name_ar: null, settings: { receipt_footer_en: 'Thanks' } }, 'Main')
    expect(r).toMatchObject({ customer: null, tendered: null, change: '0.000', footer_en: 'Thanks', footer_ar: '' })
    expect(r.seller.address).toBe('')
    expect(r.voided).toBe(false)
    expect(buildReceipt(detail({ status: 'voided' }), business, 'Main').voided).toBe(true)
  })

  it('labels branches in English, adding Arabic (when it differs) only with Arabic on documents', () => {
    expect(branchLabel({ name_en: 'Main', name_ar: 'الرئيسي' })).toBe('Main')
    expect(branchLabel({ name_en: 'Main', name_ar: 'الرئيسي' }, true)).toBe('Main · الرئيسي')
    expect(branchLabel({ name_en: 'Main', name_ar: null }, true)).toBe('Main')
    expect(branchLabel({ name_en: 'Main', name_ar: 'Main' }, true)).toBe('Main')
  })

  it('documents are English unless the business turns on Arabic', () => {
    expect(buildReceipt(detail(), business, 'Main').seller.arabic).toBe(false)
    const on = { ...business, settings: { ...business.settings, documents_arabic: true } }
    expect(buildReceipt(detail(), on, 'Main').seller.arabic).toBe(true)
    expect(
      buildStatement(
        'customer',
        { name: 'A', mobile: null, vat_number: null },
        { period: { from: null, to: '2026-12-01', opening: '0', closing: '0' }, entries: [] },
        on,
        '2026-12-01T00:00:00Z',
      ).seller.arabic,
    ).toBe(true)
  })

  it('reads the document design and falls back to safe defaults', () => {
    const r = buildReceipt(detail(), business, 'Main')
    expect(r).toMatchObject({ template: 'classic', accent: '#0f766e', logo: null, showLogoOnReceipt: true, terms_en: '' })
    const styled = buildReceipt(
      detail(),
      {
        ...business,
        settings: {
          invoice_template: 'modern',
          invoice_accent: '#1D4ED8',
          invoice_terms_ar: 'شروط',
          receipt_show_logo: false,
        },
      },
      'Main',
    )
    expect(styled).toMatchObject({ template: 'modern', accent: '#1D4ED8', terms_ar: 'شروط', showLogoOnReceipt: false })
    expect(safeAccent('red; background: url(x)')).toBe('#0f766e')
    expect(safeTemplate('fancy')).toBe('classic')
    const d = detail()
    d.header.public_token = 'a'.repeat(32)
    expect(buildReceipt(d, business, 'Main')).toMatchObject({ publicToken: 'a'.repeat(32), showQr: true, qr: null })
    expect(buildReceipt(d, { ...business, settings: { invoice_qr: false } }, 'Main').showQr).toBe(false)
  })

  it('prints every amount with 3 decimals even when the API sends JSON numbers', () => {
    const d = detail({
      grand_total: 14.5 as unknown as string,
      subtotal: 2 as unknown as string,
      rounding_adjustment: 0 as unknown as string,
    })
    d.items = [
      item({ unit_price: 7.25 as unknown as string, line_total: 14.5 as unknown as string, line_net: 14 as unknown as string }),
    ]
    d.payments = [
      {
        id: 'p',
        method: 'card',
        amount: 14.5 as unknown as string,
        tendered: null,
        change_given: '0',
        reference: null,
        received_at: '',
      },
    ]
    const r = buildReceipt(d, business, 'Main')
    expect(r.totals).toMatchObject({ total: '14.500', subtotal: '2.000', rounding: '0.000' })
    expect(r.lines[0]).toMatchObject({ unit_price: '7.250', total: '14.500', net: '14.000' })
    expect(r.payments[0].amount).toBe('14.500')
  })

  it('cash without a recorded tendered amount uses the paid amount', () => {
    const d = detail()
    d.payments = [
      { id: 'a', method: 'cash', amount: '3.000', tendered: '5.000', change_given: '2.000', reference: null, received_at: '' },
      { id: 'b', method: 'cash', amount: '2.100', tendered: null, change_given: '0.000', reference: null, received_at: '' },
    ]
    expect(buildReceipt(d, business, 'Main').tendered).toBe('7.100')
  })
})

describe('payment receipts and statements', () => {
  it('payment receipt: 3-decimal amounts, the business paper and the remaining balance', () => {
    const r = buildPaymentReceipt(
      {
        number: 'RCV-2026-00001',
        created_at: '2026-12-26T08:00:00Z',
        status: 'posted',
        method: 'card',
        amount: 12.5 as unknown as string,
        reference: 'APP-1',
        allocations: [{ sale_id: 's', invoice_number: 'INV-1', amount: '12.5' }],
      },
      { name: 'Salim', mobile: null },
      business,
      'Main',
      '3.5',
    )
    expect(r).toMatchObject({
      amount: '12.500',
      balance: '3.500',
      paper: '58mm',
      voided: false,
      allocations: [{ invoice_number: 'INV-1', amount: '12.500' }],
    })
    expect(r.seller).toMatchObject({ branch: 'Main', vat_number: 'OM1100223344' })
    expect(
      buildPaymentReceipt({ ...r, created_at: r.issuedAt, status: 'voided', allocations: [] }, r.customer, business, '', null),
    ).toMatchObject({ voided: true, balance: null })
  })

  it('statement: amounts normalised; payment methods are not printed as notes', () => {
    const s = buildStatement(
      'customer',
      { name: 'Salim', mobile: null, vat_number: null },
      {
        period: { from: '2026-12-01', to: '2026-12-31', opening: '5', closing: '7.25' },
        entries: [
          { date: '2026-12-02', kind: 'invoice', number: 'INV-1', note: null, debit: '10', credit: null, balance: '15' },
          { date: '2026-12-03', kind: 'receipt', number: 'RCV-1', note: 'card', debit: null, credit: '7.75', balance: '7.25' },
        ],
      },
      business,
      '2026-12-31T10:00:00Z',
    )
    expect(s).toMatchObject({ opening: '5.000', closing: '7.250', party: 'customer' })
    expect(s.entries.map((e) => [e.debit, e.credit, e.balance, e.note])).toEqual([
      ['10.000', null, '15.000', null],
      [null, '7.750', '7.250', null],
    ])
  })
})
