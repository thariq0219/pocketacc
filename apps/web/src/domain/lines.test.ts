import { describe, expect, it } from 'vitest'
import { ean13CheckDigit, isValidEan13, lineAmounts, parseDecimal, sumLines } from './lines'

describe('line amounts', () => {
  it('rounds net and VAT half-up to 3 decimals like the database', () => {
    const a = lineAmounts('3', '0.3335', '5')
    expect(a.net.toString()).toBe('1.001') // 1.0005 → 1.001
    expect(a.vat.toString()).toBe('0.050') // 0.05005 → 0.050
    expect(a.total.toString()).toBe('1.051')
  })

  it('matches the purchase example in the DB tests', () => {
    const a = lineAmounts('10', '1.0000', '5.000')
    expect([a.net.toString(), a.vat.toString(), a.total.toString()]).toEqual(['10.000', '0.500', '10.500'])
  })

  it('sums lines per line (not on the total) and skips invalid rows', () => {
    const s = sumLines([
      { quantity: '1', unit_cost: '0.010', rate: '5' }, // vat 0.0005 → 0.001
      { quantity: '1', unit_cost: '0.010', rate: '5' },
      { quantity: 'x', unit_cost: '1', rate: '5' },
    ])
    expect(s.subtotal.toString()).toBe('0.020')
    expect(s.vat.toString()).toBe('0.002')
  })
})

describe('parseDecimal', () => {
  it('accepts Arabic-Indic digits and enforces decimals', () => {
    expect(parseDecimal('١٢٫٥', 3)).toBe('12.5')
    expect(parseDecimal('1.2345', 3)).toBeNull()
    expect(parseDecimal('1.2345', 4)).toBe('1.2345')
    expect(parseDecimal('-2', 3)).toBeNull()
    expect(parseDecimal('-2', 3, { allowNegative: true })).toBe('-2')
    expect(parseDecimal('', 3)).toBeNull()
  })
})

describe('EAN-13', () => {
  it('computes and validates check digits', () => {
    expect(ean13CheckDigit('629104150021')).toBe(3)
    expect(isValidEan13('6291041500213')).toBe(true)
    expect(isValidEan13('6291041500214')).toBe(false)
  })
})
