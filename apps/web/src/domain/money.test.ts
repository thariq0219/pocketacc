import { describe, expect, it } from 'vitest'
import { Money, normalizeDigits } from './money'

describe('Money', () => {
  it('avoids floating-point errors', () => {
    expect(Money.of('0.1').plus('0.2').toString()).toBe('0.300')
    expect(Money.of('1.005').times(3).round().toString()).toBe('3.015')
  })

  it('rounds half-up to 3 decimals for OMR', () => {
    expect(Money.of('1.2345').round().toString()).toBe('1.235')
    expect(Money.of('1.2344').round().toString()).toBe('1.234')
    expect(Money.of('-1.2345').round().toString()).toBe('-1.235')
  })

  it('supports other currency precisions', () => {
    expect(Money.of('10.005', 2).round().toString()).toBe('10.01')
  })

  it('computes 5% VAT exactly', () => {
    expect(Money.of('19.990').times('0.05').round().toString()).toBe('1.000')
    expect(Money.of('0.100').times('0.05').round().toString()).toBe('0.005')
  })

  it('serializes as a fixed string', () => {
    expect(JSON.stringify({ a: Money.of(2) })).toBe('{"a":"2.000"}')
  })

  it('rejects invalid input', () => {
    expect(() => Money.of('abc')).toThrow(RangeError)
    expect(() => Money.of(Number.NaN)).toThrow(RangeError)
    expect(() => Money.of('1e5')).toThrow(RangeError)
  })

  it('accepts Arabic-Indic digits', () => {
    expect(Money.of('١٢٫٥٠٠').toString()).toBe('12.500')
  })
})

describe('normalizeDigits', () => {
  it('converts Eastern Arabic and Persian digits', () => {
    expect(normalizeDigits('٩٦٨٩١٢٣')).toBe('9689123')
    expect(normalizeDigits('۱۲۳')).toBe('123')
    expect(normalizeDigits('١٬٢٣٤٫٥')).toBe('1234.5')
  })
})
