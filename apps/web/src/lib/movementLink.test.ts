import { describe, expect, it } from 'vitest'
import { movementLink } from './movementLink'

describe('movementLink', () => {
  it('opens the sale, the purchase, or the purchase a supplier return belongs to', () => {
    expect(movementLink({ ref_table: 'sales', ref_id: 's1' })).toBe('/sales/s1')
    expect(movementLink({ ref_table: 'purchases', ref_id: 'p1' })).toBe('/purchases/p1')
    expect(movementLink({ ref_table: 'purchase_returns', ref_id: 'r1', ref_parent_id: 'p1' })).toBe('/purchases/p1')
    expect(movementLink({ ref_table: 'purchase_returns', ref_id: 'r1', ref_parent_id: null })).toBeNull()
    expect(movementLink({ ref_table: 'stock_adjustments', ref_id: 'a1' })).toBeNull()
  })
})
