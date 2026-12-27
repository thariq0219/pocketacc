import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultLayout, emptyTextBlock, type InvoiceLayout } from '../domain/invoiceLayout'
import type { ReceiptModel } from '../domain/receipt'
import { A4Invoice } from './Receipt'

const model = (extra: Partial<ReceiptModel> = {}): ReceiptModel => ({
  kind: 'invoice',
  validUntil: null,
  number: 'INV-1',
  issuedAt: '2026-12-25T09:30:00Z',
  originalNumber: null,
  voided: false,
  seller: {
    name_en: 'Gulf Mobiles',
    name_ar: null,
    legal_name: 'Gulf Mobiles LLC',
    vat_number: 'OM110022',
    cr_number: 'CR-77',
    address: 'Way 123, Muscat',
    mobile: '+96891234567',
    branch: 'Main',
    arabic: false,
  },
  customer: null,
  lines: [
    {
      no: 1,
      name_en: 'Charger',
      name_ar: null,
      sku: 'CHG-20',
      qty: '2',
      unit_price: '3.150',
      discount: '0.000',
      net: '6.000',
      vat: '0.300',
      rate: '5',
      total: '6.300',
    },
  ],
  vatBreakdown: [{ rate: '5', taxable: '6.000', vat: '0.300' }],
  totals: { subtotal: '6.300', discount: '0.000', taxable: '6.000', vat: '0.300', rounding: '0.000', total: '6.300' },
  payments: [],
  tendered: null,
  change: '0.000',
  paid: '6.300',
  balanceDue: '0.000',
  footer_en: 'Thank you',
  footer_ar: '',
  showSku: false,
  paper: 'a4',
  logo: null,
  showLogoOnReceipt: true,
  template: 'classic',
  accent: '#0f766e',
  layout: null,
  terms_en: 'No refunds after 7 days',
  terms_ar: '',
  publicToken: null,
  showQr: false,
  qr: null,
  ...extra,
})

const headers = () => screen.getAllByRole('columnheader').map((h) => h.textContent)
const own = (patch: Partial<InvoiceLayout>): InvoiceLayout => ({ ...defaultLayout('classic'), ...patch })

afterEach(cleanup)

describe('A4 invoice layout', () => {
  it('prints the design’s own layout when there is none', () => {
    render(<A4Invoice r={model()} />)
    expect(headers()).toEqual(['#', 'Description', 'Qty', 'Unit price', 'Discount', 'Net', 'VAT', 'Total'])
    const text = document.body.textContent ?? ''
    expect(text).toContain('CR-77')
    expect(text.indexOf('No refunds')).toBeLessThan(text.indexOf('Thank you'))
    expect(text).not.toContain('Authorised signature')
  })

  it('hides columns and details, and prints blocks in order', () => {
    const layout = own({
      header: 'stacked',
      seller: { legal_name: false, address: true, mobile: false, cr: false },
      columns: { no: false, sku: true, unit_price: false, discount: false, net: false, vat: false },
      blocks: [
        { type: 'footer' },
        { ...emptyTextBlock(), title_en: 'Bank details', body_en: 'IBAN OM00' } as InvoiceLayout['blocks'][number],
        { type: 'signature' },
      ],
    })
    render(<A4Invoice r={model({ layout })} />)
    expect(headers()).toEqual(['Description', 'Qty', 'Total'])
    const text = document.body.textContent ?? ''
    expect(text).toContain('CHG-20')
    expect(text).not.toContain('CR-77')
    expect(text).not.toContain('+96891234567')
    expect(text).not.toContain('No refunds')
    expect(text).toContain('OM110022')
    const order = ['Thank you', 'Bank details', 'IBAN OM00', 'Authorised signature'].map((s) => text.indexOf(s))
    expect(order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1]))).toBe(true)
  })

  it('keeps the VAT columns on tax invoices', () => {
    const layout = own({ columns: { no: false, sku: false, unit_price: false, discount: false, net: false, vat: false } })
    render(<A4Invoice r={model({ kind: 'tax_invoice', layout, template: 'modern' })} />)
    expect(headers()).toEqual(['Description', 'Qty', 'Unit price', 'Net', 'VAT', 'Total'])
  })

  it('centres the header', () => {
    render(<A4Invoice r={model({ layout: own({ header: 'centered', text: 'l' }), template: 'minimal' })} />)
    expect(screen.getByText('Gulf Mobiles').closest('.text-center')).not.toBeNull()
  })
})
