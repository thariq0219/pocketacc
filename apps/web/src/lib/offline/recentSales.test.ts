import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ recentSales: vi.fn(), saleDetails: vi.fn() }))
vi.mock('../../data/api/sales', () => ({ salesService: api }))

import type { SaleDetail, SaleHeader } from '../../data/api/sales'
import { db } from './db'
import { clearSavedData } from './persist'
import {
  cachedSale,
  cachedSales,
  maybeRefreshRecentSales,
  orOfflineCopy,
  RECENT_SALES,
  recentSalesInfo,
  refreshRecentSales,
} from './recentSales'

const BIZ = 'b1'
const ME = 'u1'

const header = (n: number, extra: Partial<SaleHeader> = {}): SaleHeader =>
  ({
    id: `s${n}`,
    invoice_number: `INV-${String(n).padStart(4, '0')}`,
    created_at: new Date(Date.UTC(2026, 11, 1) + n * 60_000).toISOString(),
    business_date: n < 100 ? '2026-12-01' : '2026-12-02',
    status: 'finalized',
    amount_paid: '1.000',
    balance_due: '0.000',
    payment_status: 'paid',
    ...extra,
  }) as SaleHeader
const detail = (h: SaleHeader): SaleDetail => ({ header: h, items: [], payments: [], creditNote: null, original: null })

let server: SaleHeader[] = []
beforeEach(async () => {
  await db.docs.clear()
  await db.meta.clear()
  server = []
  api.recentSales.mockReset().mockImplementation(async (_b: string, limit: number, after?: string) =>
    server
      .filter((h) => !after || h.created_at > after)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, limit),
  )
  api.saleDetails.mockReset().mockImplementation(async (ids: string[]) => server.filter((h) => ids.includes(h.id)).map(detail))
})

describe('recent sales copy', () => {
  it('keeps the newest RECENT_SALES and fetches details in chunks', async () => {
    server = Array.from({ length: RECENT_SALES + 20 }, (_, i) => header(i + 1))
    const info = await refreshRecentSales(BIZ, ME, true)
    expect(info.count).toBe(RECENT_SALES)
    expect(api.saleDetails).toHaveBeenCalledTimes(4)
    expect(await cachedSale(ME, 's220')).toBeDefined()
    expect(await cachedSale(ME, 's20')).toBeUndefined()
  })

  it('fetches only new sales between full checks, and changed ones on a full check', async () => {
    server = [header(1), header(2)]
    await refreshRecentSales(BIZ, ME, true)
    server.push(header(3))
    api.saleDetails.mockClear()
    await refreshRecentSales(BIZ, ME, false)
    expect(api.recentSales).toHaveBeenLastCalledWith(BIZ, RECENT_SALES, header(2).created_at)
    expect(api.saleDetails).toHaveBeenCalledWith(['s3'])

    server[0] = header(1, { status: 'voided' })
    server.splice(1, 1)
    api.saleDetails.mockClear()
    await refreshRecentSales(BIZ, ME, true)
    expect(api.saleDetails).toHaveBeenCalledWith(['s1'])
    expect((await cachedSale(ME, 's1'))?.header.status).toBe('voided')
    expect(await cachedSale(ME, 's2')).toBeUndefined()
  })

  it('filters the offline list like the Sales page', async () => {
    server = [header(1), header(2), header(150)]
    await refreshRecentSales(BIZ, ME, true)
    expect((await cachedSales(BIZ, ME)).map((h) => h.id)).toEqual(['s150', 's2', 's1'])
    expect((await cachedSales(BIZ, ME, { from: '2026-12-02' })).map((h) => h.id)).toEqual(['s150'])
    expect((await cachedSales(BIZ, ME, { to: '2026-12-01', query: 'inv-0002' })).map((h) => h.id)).toEqual(['s2'])
    expect(await cachedSales(BIZ, 'someone-else')).toEqual([])
  })

  it('refreshes only when due, and always when forced', async () => {
    server = [header(1)]
    const t0 = Date.UTC(2026, 11, 27, 8)
    await maybeRefreshRecentSales(BIZ, ME, false, t0)
    expect(api.recentSales).toHaveBeenCalledTimes(1)
    await maybeRefreshRecentSales(BIZ, ME, false, t0 + 60_000)
    expect(api.recentSales).toHaveBeenCalledTimes(1)
    await maybeRefreshRecentSales(BIZ, ME, true, t0 + 60_000)
    expect(api.recentSales).toHaveBeenCalledTimes(2)
    expect(api.recentSales).toHaveBeenLastCalledWith(BIZ, RECENT_SALES, undefined)
    await maybeRefreshRecentSales(BIZ, ME, false, t0 + 6 * 60_000)
    expect(api.recentSales).toHaveBeenLastCalledWith(BIZ, RECENT_SALES, header(1).created_at)
    await maybeRefreshRecentSales(BIZ, ME, false, t0 + 2 * 3_600_000)
    expect(api.recentSales).toHaveBeenLastCalledWith(BIZ, RECENT_SALES, undefined)
  })

  it('is wiped on sign-out', async () => {
    server = [header(1)]
    await refreshRecentSales(BIZ, ME, true)
    await clearSavedData()
    expect(await cachedSale(ME, 's1')).toBeUndefined()
    expect(await recentSalesInfo(BIZ, ME)).toBeUndefined()
  })
})

describe('orOfflineCopy', () => {
  const network = new TypeError('Failed to fetch')
  it('uses the server when it answers', async () => {
    expect(
      await orOfflineCopy(
        async () => 1,
        async () => 2,
      ),
    ).toEqual({ data: 1, offline: false })
  })
  it('uses the copy on a network error', async () => {
    const r = await orOfflineCopy(
      () => Promise.reject(network),
      async () => 2,
    )
    expect(r).toEqual({ data: 2, offline: true })
  })
  it('throws when there is no copy, or the error is not the network', async () => {
    await expect(
      orOfflineCopy(
        () => Promise.reject(network),
        async () => undefined,
      ),
    ).rejects.toBe(network)
    const denied = { code: 'P0001', message: 'forbidden' }
    await expect(
      orOfflineCopy(
        () => Promise.reject(denied),
        async () => 2,
      ),
    ).rejects.toBe(denied)
  })
})
