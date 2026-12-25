import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
const { refreshStock } = await import('./business')

describe('refreshStock', () => {
  it('marks every screen that shows stock quantities as out of date', async () => {
    const qc = new QueryClient()
    const keys = [
      ['products', 'biz', '', '', 'active', 0],
      ['product', 'p1'],
      ['stock', 'biz', 'br1', 'all', '', 0],
      ['valuation', 'biz', 'br1'],
      ['movements', 'p1', null, 'br1', 0],
      ['picker', 'biz', 'cha'],
      ['owner-dashboard', 'biz', '2026-12-25', ''],
      ['products', 'other-biz'],
    ]
    for (const k of keys) qc.setQueryData(k, 1)
    await refreshStock(qc, 'biz')
    const stale = keys.map((k) => qc.getQueryState(k)?.isInvalidated)
    expect(stale).toEqual([true, true, true, true, true, true, true, false])
  })
})
