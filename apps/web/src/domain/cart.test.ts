import { describe, expect, it } from 'vitest'
import {
  addCustomLine,
  addItem,
  amountValue,
  cartTotals,
  emptyCart,
  invalidLines,
  lineKey,
  needsDiscountPermission,
  paymentPlan,
  proformaLine,
  removeLine,
  setDiscount,
  setPrice,
  setQuantity,
  toCartItem,
  toSaleLines,
  type CartItemSource,
} from './cart'

const phone: CartItemSource = {
  product_id: 'p1',
  variant_id: null,
  sku: 'IPH',
  label: 'Phone',
  selling_price: '105.000',
  price_includes_vat: true,
  tax_code: 'STD',
  allows_decimal: false,
}
const rice: CartItemSource = {
  ...phone,
  product_id: 'p2',
  sku: 'RICE',
  selling_price: '0.800',
  price_includes_vat: false,
  allows_decimal: true,
}
const rates = { STD: '5', ZERO: '0' }

describe('cart', () => {
  it('adds items and merges repeated scans', () => {
    let c = addItem(emptyCart(), phone)
    c = addItem(c, phone)
    c = addItem(c, rice, '1.5')
    expect(c.lines.map((l) => [l.key, l.quantity])).toEqual([
      [lineKey('p1', null), '2'],
      [lineKey('p2', null), '1.5'],
    ])
    expect(removeLine(c, lineKey('p1', null)).lines).toHaveLength(1)
  })

  it('previews totals with the shared engine', () => {
    const c = addItem(addItem(emptyCart(), phone), rice, '2')
    const t = cartTotals(c, rates, true)
    expect(t.ok && t.priced.grand_total).toBe('106.680') // 105.000 incl. + 1.600 + 0.080 VAT
    const noVat = cartTotals(c, rates, false)
    expect(noVat.ok && noVat.priced.vat_total).toBe('0.000')
    expect(cartTotals(emptyCart(), rates, true)).toMatchObject({ ok: true, priced: { grand_total: '0.000' } })
  })

  it('flags fractional pieces and bad quantities', () => {
    let c = addItem(emptyCart(), phone)
    c = setQuantity(c, lineKey('p1', null), '1.5')
    expect(invalidLines(c)).toEqual([lineKey('p1', null)])
    expect(cartTotals(c, rates, true)).toEqual({ ok: false, error: 'invalid_quantity' })
    c = setQuantity(c, lineKey('p1', null), '0')
    expect(invalidLines(c)).toHaveLength(1)
  })

  it('reports engine errors such as a discount above the line', () => {
    const c = setDiscount(addItem(emptyCart(), rice), lineKey('p2', null), '5')
    expect(cartTotals(c, rates, true)).toEqual({ ok: false, error: 'discount_exceeds_total' })
  })

  it('knows when a discount permission is needed and sends only overrides', () => {
    let c = addItem(addItem(emptyCart(), phone), rice)
    expect(needsDiscountPermission(c)).toBe(false)
    expect(toSaleLines(c)).toEqual([
      { product_id: 'p1', variant_id: null, quantity: '1' },
      { product_id: 'p2', variant_id: null, quantity: '1' },
    ])
    c = setPrice(c, lineKey('p1', null), '100')
    c = setDiscount(c, lineKey('p2', null), '0.1')
    expect(needsDiscountPermission(c)).toBe(true)
    expect(toSaleLines(c)).toEqual([
      { product_id: 'p1', variant_id: null, quantity: '1', unit_price: '100.000' },
      { product_id: 'p2', variant_id: null, quantity: '1', discount: '0.100' },
    ])
    expect(needsDiscountPermission({ ...addItem(emptyCart(), phone), invoice_discount: '1' })).toBe(true)
    const fixed = { ...addItem(emptyCart(), phone) }
    fixed.lines = fixed.lines.map((l) => ({ ...l, price: '90.000', fixed_price: true }))
    expect(needsDiscountPermission(fixed)).toBe(false)
    expect(toSaleLines(fixed)[0].unit_price).toBe('90.000')
  })
})

describe('paymentPlan', () => {
  it('cash gives change and records what was tendered', () => {
    expect(paymentPlan('7.350', [{ method: 'cash', amount: '10' }])).toEqual({
      payments: [{ method: 'cash', amount: '7.350', tendered: '10.000' }],
      paid: '7.350',
      remaining: '0.000',
      change: '2.650',
      error: null,
    })
  })

  it('split card + cash: card first, cash covers the rest', () => {
    const p = paymentPlan('10.000', [
      { method: 'cash', amount: '5' },
      { method: 'card', amount: '6', reference: ' A1 ' },
    ])
    expect(p.payments).toEqual([
      { method: 'card', amount: '6.000', reference: 'A1' },
      { method: 'cash', amount: '4.000', tendered: '5.000' },
    ])
    expect(p.change).toBe('1.000')
  })

  it('partial payment leaves a balance; cards cannot overpay', () => {
    expect(paymentPlan('10.000', [{ method: 'card', amount: '4' }])).toMatchObject({ paid: '4.000', remaining: '6.000' })
    expect(paymentPlan('10.000', [{ method: 'card', amount: '11' }]).error).toBe('overpayment')
    expect(paymentPlan('10.000', [{ method: 'cash', amount: '' }]).payments).toEqual([])
  })
})

describe('cart input handling', () => {
  it('maps picked items, tolerates half-typed amounts and rejects bad ones', () => {
    const item = toCartItem({ ...phone, selling_price: '' }, true)
    expect(item).toMatchObject({ selling_price: '0.000', allows_decimal: true })
    let c = addItem(emptyCart(), rice)
    c = setDiscount(c, lineKey('p2', null), '0.')
    expect(cartTotals(c, rates, true).ok).toBe(true)
    expect(amountValue('')).toBe('0')
    expect(amountValue('2.')).toBe('2')
    c = setPrice(c, lineKey('p2', null), '1..2')
    expect(cartTotals(c, rates, true)).toEqual({ ok: false, error: 'invalid_price' })
    expect(needsDiscountPermission(c)).toBe(true) // an unreadable price counts as a change
    expect(cartTotals({ ...addItem(emptyCart(), rice), invoice_discount: 'x' }, rates, true)).toEqual({
      ok: false,
      error: 'invalid_price',
    })
  })

  it('uses 0% for unknown tax codes and quantities sent without trailing dots', () => {
    const c = setQuantity(addItem(emptyCart(), { ...rice, tax_code: 'NEW' }), lineKey('p2', null), '2.')
    const t = cartTotals(c, rates, true)
    expect(t.ok && t.priced.vat_total).toBe('0.000')
    expect(toSaleLines(c)[0].quantity).toBe('2')
  })
})

describe('open-price items', () => {
  const recharge: CartItemSource = { ...phone, product_id: 'p9', sku: 'RCH', selling_price: '0.000', open_price: true }

  it('carries the open_price flag from the picked product', () => {
    const item = toCartItem(
      {
        product_id: 'p9',
        variant_id: null,
        sku: 'RCH',
        label: 'Recharge',
        selling_price: '0',
        price_includes_vat: true,
        tax_code: 'ZERO',
        open_price: true,
      },
      false,
    )
    expect(item.open_price).toBe(true)
    expect(toCartItem({ ...item, open_price: false }, false).open_price).toBeUndefined()
  })

  it('adds one line per entered price and sends the price', () => {
    let c = addItem(emptyCart(), recharge, '1', '5')
    c = addItem(c, recharge, '1', '5')
    c = addItem(c, recharge, '1', '2.5')
    expect(c.lines.map((l) => [l.price, l.quantity])).toEqual([
      ['5.000', '2'],
      ['2.500', '1'],
    ])
    expect(toSaleLines(c)[0]).toEqual({ product_id: 'p9', variant_id: null, quantity: '2', unit_price: '5.000' })
  })

  it('needs no discount permission for the entered price, but does for a discount', () => {
    const c = addItem(emptyCart(), recharge, '1', '5')
    expect(needsDiscountPermission(c)).toBe(false)
    expect(needsDiscountPermission(setDiscount(c, c.lines[0].key, '0.500'))).toBe(true)
  })

  it('rejects a zero price', () => {
    const c = addItem(emptyCart(), recharge)
    expect(invalidLines(c)).toEqual([c.lines[0].key])
    expect(invalidLines(setPrice(c, c.lines[0].key, '1.000'))).toEqual([])
  })
})

describe('one-off proforma lines', () => {
  const line = { name: ' Installation ', quantity: '2', price: '10.5', tax_code: 'STD', price_includes_vat: true }

  it('are priced like any line and sent as typed lines, not products', () => {
    const cart = addCustomLine(emptyCart(), line, 'custom:1')
    expect(cart.lines[0]).toMatchObject({ custom: true, label: 'Installation', price: '10.500', product_id: '' })
    const totals = cartTotals(cart, { STD: '5' }, true)
    expect(totals.ok && totals.priced.grand_total).toBe('21.000')
    expect(needsDiscountPermission(cart)).toBe(false)
    expect(toSaleLines(cart)).toEqual([
      {
        custom: true,
        name_en: 'Installation',
        quantity: '2',
        unit_price: '10.500',
        tax_code: 'STD',
        price_includes_vat: true,
      },
    ])
    expect(needsDiscountPermission(setDiscount(cart, 'custom:1', '1'))).toBe(true)
  })

  it('come back from a saved proforma as one-off lines', () => {
    const saved = {
      id: 'i9',
      line_no: 2,
      product_id: null,
      variant_id: null,
      sku: null,
      custom: true,
      name_en: 'Installation',
      name_ar: null,
      quantity: '2.000',
      unit_price: '10.500',
      price_includes_vat: true,
      line_discount: '0.000',
      invoice_discount: '0.000',
      tax_code: 'STD',
      tax_rate: '5.000',
      line_gross: '21.000',
      line_net: '20.000',
      line_vat: '1.000',
      line_total: '21.000',
    }
    expect(proformaLine(saved, 'Installation')).toMatchObject({
      custom: true,
      key: 'custom:i9',
      quantity: '2',
      price: '10.500',
      fixed_price: true,
    })
    expect(proformaLine({ ...saved, custom: false, product_id: 'p1', sku: 'P1' }, 'Cable', ':2')).toMatchObject({
      key: 'p1::2',
      sku: 'P1',
      label: 'Cable',
    })
  })
})
