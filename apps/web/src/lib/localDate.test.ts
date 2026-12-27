import { describe, expect, it } from 'vitest'
import { addDays, isDate, monthStart } from './localDate'

describe('local dates', () => {
  it('moves across month and year ends and leap days', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29')
    expect(addDays('2027-01-10', -6)).toBe('2027-01-04')
  })
  it('month start and date checks', () => {
    expect(monthStart('2027-01-10')).toBe('2027-01-01')
    expect(isDate('2027-01-10')).toBe(true)
    expect(isDate('2027-13-10')).toBe(false)
    expect(isDate('x')).toBe(false)
    expect(isDate(null)).toBe(false)
  })
})
