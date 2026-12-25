import { describe, expect, it } from 'vitest'
import { barHeight, maxAmount, percentChange, shiftDate } from './overview'

describe('overview helpers', () => {
  it('shifts dates across month and year ends', () => {
    expect(shiftDate('2026-12-31', 1)).toBe('2027-01-01')
    expect(shiftDate('2026-03-01', -1)).toBe('2026-02-28')
    expect(shiftDate('2028-03-01', -1)).toBe('2028-02-29')
  })

  it('computes whole-percent change', () => {
    expect(percentChange('15.000', '10.000')).toBe(50)
    expect(percentChange('5.000', '10.000')).toBe(-50)
    expect(percentChange('10.005', '10.000')).toBe(0)
    expect(percentChange('3.000', '0.000')).toBeNull()
    expect(percentChange('3.000', '-1.000')).toBeNull()
  })

  it('scales bars to the largest day', () => {
    expect(barHeight('5.000', '10.000')).toBe(50)
    expect(barHeight('0.010', '10.000')).toBe(2)
    expect(barHeight('0.000', '10.000')).toBe(0)
    expect(barHeight('-1.000', '10.000')).toBe(0)
    expect(barHeight('1.000', '0.000')).toBe(0)
    expect(maxAmount(['1.000', '7.250', '-3.000'])).toBe('7.250')
    expect(maxAmount([])).toBe('0.000')
  })
})
