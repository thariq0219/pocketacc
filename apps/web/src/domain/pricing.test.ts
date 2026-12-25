import { describe, expect, it } from 'vitest'
import fixtures from './pricing.fixtures.json'
import { allocate, cashApplied, priceCart, PricingError } from './pricing'

describe('priceCart — shared fixtures (also run against SQL)', () => {
  for (const c of fixtures.cases) {
    it(c.name, () => {
      const r = priceCart(c.lines, c.invoice_discount)
      expect(r.lines.map(({ gross, discount, net, vat, total }) => ({ gross, discount, net, vat, total }))).toEqual(
        c.expect.lines,
      )
      const { lines: _ignored, ...totals } = c.expect
      expect({
        subtotal: r.subtotal,
        discount_total: r.discount_total,
        taxable_total: r.taxable_total,
        vat_total: r.vat_total,
        grand_total: r.grand_total,
      }).toEqual(totals)
    })
  }
  for (const c of fixtures.errors) {
    it(`rejects: ${c.name}`, () => {
      expect(() => priceCart(c.lines, c.invoice_discount)).toThrow(PricingError)
      try {
        priceCart(c.lines, c.invoice_discount)
      } catch (e) {
        expect((e as PricingError).key).toBe(c.error)
      }
    })
  }
})

describe('invariants', () => {
  it('every line satisfies net + vat = total and totals equal the sum of lines', () => {
    for (const c of fixtures.cases) {
      const r = priceCart(c.lines, c.invoice_discount)
      let grand = 0
      for (const l of r.lines) {
        expect(Math.round((Number(l.net) + Number(l.vat)) * 1000)).toBe(Math.round(Number(l.total) * 1000))
        grand += Math.round(Number(l.total) * 1000)
      }
      expect(grand).toBe(Math.round(Number(r.grand_total) * 1000))
    }
  })

  it('allocation always sums exactly to the discount', () => {
    const bases = ['0.333', '1.999', '7.100', '0.001', '12.345']
    for (const d of ['0.001', '0.007', '1.000', '3.333', '21.778']) {
      const parts = allocate(d, bases)
      const sum = parts.reduce((s, p) => s + Math.round(Number(p) * 1000), 0)
      expect(sum).toBe(Math.round(Number(d) * 1000))
    }
  })

  it('allocation of zero is zero and needs a positive base otherwise', () => {
    expect(allocate('0', ['0', '0'])).toEqual(['0.000', '0.000'])
    expect(() => allocate('1', ['0'])).toThrow(PricingError)
  })

  it('rejects negative prices and discounts', () => {
    expect(() => priceCart([{ qty: '1', price: '-1', discount: '0', rate: '5', inclusive: false }])).toThrow(PricingError)
    expect(() => priceCart([{ qty: '1', price: '1', discount: '0', rate: '5', inclusive: false }], '-1')).toThrow(PricingError)
  })
})

describe('cashApplied', () => {
  it('gives change only when tendered exceeds the amount due', () => {
    expect(cashApplied('10.000', '7.350')).toEqual({ amount: '7.350', change: '2.650' })
    expect(cashApplied('5.000', '7.350')).toEqual({ amount: '5.000', change: '0.000' })
    expect(cashApplied('5.000', '0')).toEqual({ amount: '0.000', change: '5.000' })
  })
})
