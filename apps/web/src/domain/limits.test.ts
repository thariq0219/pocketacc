import { describe, expect, it } from 'vitest'
import { limitChanges, parseLimit } from './limits'

describe('parseLimit', () => {
  it('accepts whole numbers in range only', () => {
    expect(parseLimit('devices', ' 10 ')).toBe(10)
    expect(parseLimit('branches', '100')).toBe(100)
    expect(parseLimit('branches', '101')).toBeNull()
    expect(parseLimit('users', '0')).toBeNull()
    expect(parseLimit('users', '2.5')).toBeNull()
    expect(parseLimit('users', '')).toBeNull()
  })
})

describe('limitChanges', () => {
  const used = { users: 3, branches: 1, devices: 2 }
  it('lists only what changes, marking lowered limits and limits below use', () => {
    expect(limitChanges({ users: 10, branches: 3, devices: 6 }, { users: 10, branches: 3, devices: 6 }, used)).toEqual([])
    expect(limitChanges({ users: 10, branches: 3, devices: 6 }, { users: 12, branches: 3, devices: 1 }, used)).toEqual([
      { key: 'users', from: 10, to: 12, used: 3, lowered: false, belowUse: false },
      { key: 'devices', from: 6, to: 1, used: 2, lowered: true, belowUse: true },
    ])
  })
  it('a limit that was not set is never "lowered"', () => {
    expect(limitChanges({ users: null, branches: 3, devices: 6 }, { users: 2, branches: 3, devices: 6 }, used)[0]).toMatchObject({
      lowered: false,
      belowUse: true,
    })
  })
})
