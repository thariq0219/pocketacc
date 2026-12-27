import { beforeEach, describe, expect, it } from 'vitest'
import { takeOrderNumber } from './orderNumber'

describe('takeOrderNumber', () => {
  beforeEach(() => localStorage.clear())

  it('counts per business and day; later tills get a letter', () => {
    const day = new Date('2026-12-27T10:00:00')
    expect(takeOrderNumber('b1', 'D01', day)).toBe('1')
    expect(takeOrderNumber('b1', 'D01', day)).toBe('2')
    expect(takeOrderNumber('b2', null, day)).toBe('1')
    expect(takeOrderNumber('b1', 'D02', day)).toBe('B3')
    expect(takeOrderNumber('b1', 'D01', new Date('2026-12-28T09:00:00'))).toBe('1')
  })

  it('starts again if the saved counter is unreadable', () => {
    localStorage.setItem('pocketacc.orderNumber.b1', '{oops')
    expect(takeOrderNumber('b1', 'D01', new Date('2026-12-27T10:00:00'))).toBe('1')
  })
})
