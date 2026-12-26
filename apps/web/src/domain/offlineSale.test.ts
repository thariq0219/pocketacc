import { describe, expect, it } from 'vitest'
import { addItem, cartTotals, emptyCart, paymentPlan } from './cart'
import { offlineSaleDetail } from './offlineSale'
import { buildReceipt } from './receipt'
import type { BusinessProfile } from '../data/api/sales'

const item = (id: string, price: string) => ({
  product_id: id,
  variant_id: null,
  sku: id.toUpperCase(),
  label: `Item ${id}`,
  selling_price: price,
  price_includes_vat: true,
  tax_code: 'STD',
  allows_decimal: false,
})

describe('offline sale receipt', () => {
  it('prints the device totals, both names, the payment and the change', () => {
    let cart = addItem(emptyCart(), item('a', '1.050'), '2')
    cart = addItem(cart, item('b', '0.525'))
    cart = { ...cart, customer: { id: 'c1', name: 'Ahmed', mobile: '+96899112233', vat_number: null } }
    const rates = { STD: '5' }
    const totals = cartTotals(cart, rates, true)
    if (!totals.ok) throw new Error(totals.error)
    const plan = paymentPlan(totals.priced.grand_total, [
      { method: 'card', amount: '1.000' },
      { method: 'cash', amount: '5' },
    ])
    const detail = offlineSaleDetail({
      id: 's1',
      invoice_number: 'INV-2026-000050',
      business_id: 'biz',
      branch_id: 'br1',
      created_at: '2026-12-26T09:00:00Z',
      business_date: '2026-12-26',
      cart,
      priced: totals.priced,
      rates,
      plan,
      names: [{ sku: 'A', name_en: 'Charger', name_ar: 'شاحن' }, null],
    })
    expect(detail.header).toMatchObject({
      invoice_number: 'INV-2026-000050',
      grand_total: '2.625',
      amount_paid: '2.625',
      balance_due: '0.000',
      payment_status: 'paid',
      public_token: null,
      customer_snapshot: { name: 'Ahmed', mobile: '+96899112233', vat_number: null },
    })
    expect(detail.items.map((i) => [i.name_en, i.name_ar, i.quantity, i.line_total, i.tax_rate])).toEqual([
      ['Charger', 'شاحن', '2', '2.100', '5'],
      ['Item b', null, '1', '0.525', '5'],
    ])
    expect(detail.payments.map((p) => [p.method, p.amount, p.change_given])).toEqual([
      ['card', '1.000', '0.000'],
      ['cash', '1.625', '3.375'],
    ])

    const model = buildReceipt(detail, { name_en: 'Shop', vat_registered: true, settings: {} } as BusinessProfile, 'Main')
    expect(model).toMatchObject({ number: 'INV-2026-000050', change: '3.375', tendered: '5.000', publicToken: null })
    expect(model.totals.total).toBe('2.625')
  })

  it('a partly paid sale on credit shows the balance due', () => {
    const cart = addItem(emptyCart(), item('a', '10.000'))
    const totals = cartTotals(cart, { STD: '5' }, true)
    if (!totals.ok) throw new Error(totals.error)
    const plan = paymentPlan('10.000', [{ method: 'cash', amount: '4' }])
    const detail = offlineSaleDetail({
      id: 's2',
      invoice_number: 'N',
      business_id: 'biz',
      branch_id: 'br1',
      created_at: '2026-12-26T09:00:00Z',
      business_date: '2026-12-26',
      cart,
      priced: totals.priced,
      rates: {},
      plan,
      names: [null],
    })
    expect(detail.header).toMatchObject({ amount_paid: '4.000', balance_due: '6.000', payment_status: 'partial' })
    expect(detail.items[0].tax_rate).toBe('0')
  })
})
