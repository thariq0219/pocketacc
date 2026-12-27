import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  snapshot: vi.fn(),
  register: vi.fn(),
  reserveNumbers: vi.fn(),
  createSale: vi.fn(),
}))
vi.mock('../../data/api/devices', () => ({
  deviceService: { snapshot: api.snapshot, register: api.register, reserveNumbers: api.reserveNumbers },
}))
vi.mock('../../data/api/sales', () => ({ salesService: { createSale: api.createSale } }))

import type { SaleInput } from '../../data/api/sales'
import { cachedNames, lookupCached, refreshCatalog, searchCached, searchCachedCustomers } from './catalog'
import { db } from './db'
import { localDevice, offlineBlock, offlineHoursLeft, prepareDevice, reuseDevice, type LocalDevice } from './device'
import { backoffMs, listOutbox, queueOfflineSale, recoverOutbox, retryEntry, syncOutbox } from './sync'

const BIZ = 'b1'
const BR = 'br1'

const snapshot = {
  products: [
    {
      id: 'p1',
      sku: 'CAB-1',
      name_en: 'USB cable',
      name_ar: 'كيبل',
      unit_id: 'u',
      selling_price: '1.500',
      price_includes_vat: true,
      tax_code: 'STD',
      has_variants: false,
      track_stock: true,
      open_price: false,
    },
    {
      id: 'p2',
      sku: 'TSH',
      name_en: 'T-shirt',
      name_ar: null,
      unit_id: 'u',
      selling_price: '5.000',
      price_includes_vat: true,
      tax_code: 'STD',
      has_variants: true,
      track_stock: true,
      open_price: null,
    },
  ],
  variants: [
    { id: 'v1', product_id: 'p2', sku: 'TSH-S', name_en: 'Small', name_ar: 'صغير', selling_price: null },
    { id: 'v2', product_id: 'p2', sku: 'TSH-L', name_en: 'Large', name_ar: null, selling_price: '6.000' },
    { id: 'v9', product_id: 'gone', sku: 'X', name_en: 'Orphan', name_ar: null, selling_price: null },
  ],
  codes: [
    { code: '6291234567890', product_id: 'p1', variant_id: null },
    { code: '111', product_id: 'p2', variant_id: null },
    { code: '222', product_id: 'p2', variant_id: 'v2' },
  ],
  customers: [{ id: 'c1', name: 'Ahmed Said', mobile: '+96899112233', vat_number: null }],
}

const sale = (id: string): SaleInput => ({
  id,
  idempotency_key: `k-${id}`,
  business_id: BIZ,
  branch_id: BR,
  lines: [{ product_id: 'p1', variant_id: null, quantity: '1' }],
  payments: [{ method: 'cash', amount: '1.500' }],
  expected_total: '1.500',
})

async function seedDevice(patch: Partial<LocalDevice> = {}) {
  const d: LocalDevice = {
    id: 'dev1',
    code: 'D01',
    business_id: BIZ,
    branch_id: BR,
    status: 'active',
    offline_max_hours: 168,
    numbers: ['INV-1', 'INV-2'],
    last_online_at: new Date().toISOString(),
    ...patch,
  }
  await db.meta.put({ key: `device:${BIZ}:${BR}`, value: d })
  return d
}

beforeEach(async () => {
  vi.clearAllMocks()
  await Promise.all([db.items.clear(), db.customers.clear(), db.meta.clear(), db.outbox.clear()])
})

describe('catalog cache', () => {
  it('flattens variants, searches every word and finds barcodes', async () => {
    api.snapshot.mockResolvedValue(snapshot)
    const info = await refreshCatalog(BIZ, true)
    expect(info).toMatchObject({ items: 3, customers: 1 })

    expect((await searchCached(BIZ, 'usb')).map((i) => i.sku)).toEqual(['CAB-1'])
    expect((await searchCached(BIZ, 'shirt large')).map((i) => i.sku)).toEqual(['TSH-L'])
    expect(await searchCached(BIZ, ' ')).toEqual([])

    const [cable] = await lookupCached(BIZ, '6291234567890')
    expect(cable).toMatchObject({ product_id: 'p1', selling_price: '1.500' })
    expect((await lookupCached(BIZ, 'cab-1'))[0].sku).toBe('CAB-1')
    // A product barcode matches every variant; a variant barcode just that one.
    expect((await lookupCached(BIZ, '111')).map((i) => i.sku).sort()).toEqual(['TSH-L', 'TSH-S'])
    expect((await lookupCached(BIZ, '222')).map((i) => i.selling_price)).toEqual(['6.000'])
    expect(await lookupCached('other-biz', '222')).toEqual([])

    expect((await searchCachedCustomers(BIZ, '9911')).map((c) => c.id)).toEqual(['c1'])
    const names = await cachedNames(BIZ, [
      { product_id: 'p2', variant_id: 'v1' },
      { product_id: 'p1', variant_id: null },
      { product_id: 'nope', variant_id: null },
    ])
    expect(names).toEqual([
      { sku: 'TSH-S', name_en: 'T-shirt – Small', name_ar: 'T-shirt – صغير' },
      { sku: 'CAB-1', name_en: 'USB cable', name_ar: 'كيبل' },
      null,
    ])
  })

  it('refreshes at most every 10 minutes unless forced', async () => {
    api.snapshot.mockResolvedValue(snapshot)
    const t0 = Date.parse('2026-12-26T08:00:00Z')
    await refreshCatalog(BIZ, false, t0)
    await refreshCatalog(BIZ, false, t0 + 5 * 60_000)
    expect(api.snapshot).toHaveBeenCalledTimes(1)
    await refreshCatalog(BIZ, false, t0 + 11 * 60_000)
    expect(api.snapshot).toHaveBeenCalledTimes(2)
  })
})

describe('device and number pool', () => {
  it('registers once, tops up and leaves out numbers used by unsynced sales', async () => {
    api.register.mockResolvedValue({ id: 'dev1', device_code: 'D01', offline_max_hours: 168 })
    api.reserveNumbers.mockResolvedValue({ status: 'active', offline_max_hours: 168, numbers: ['INV-1', 'INV-2', 'INV-3'] })
    const d = await prepareDevice(BIZ, BR)
    expect(d).toMatchObject({ code: 'D01', numbers: ['INV-1', 'INV-2', 'INV-3'] })

    await queueOfflineSale(sale('s1'), { grand_total: '1.500', change: '0.000', user_id: 'u1' })
    // The server has not seen INV-1 yet, so it still reports it unused.
    const again = await prepareDevice(BIZ, BR)
    expect(api.register).toHaveBeenCalledTimes(1)
    expect(again.numbers).toEqual(['INV-2', 'INV-3'])
  })

  it('a revoked device stays revoked and is not registered again', async () => {
    await seedDevice()
    api.reserveNumbers.mockResolvedValue({ status: 'revoked', offline_max_hours: 168, numbers: [] })
    const d = await prepareDevice(BIZ, BR)
    expect(d.status).toBe('revoked')
    await prepareDevice(BIZ, BR)
    expect(api.register).not.toHaveBeenCalled()
    expect(api.reserveNumbers).toHaveBeenCalledTimes(1)
    expect(offlineBlock(d)).toBe('device_revoked')
  })

  it('a revoked device can be registered again on request, as a new device', async () => {
    await seedDevice({ status: 'revoked' })
    api.register.mockResolvedValue({ id: 'dev2', device_code: 'D02', offline_max_hours: 168 })
    api.reserveNumbers.mockResolvedValue({ status: 'active', offline_max_hours: 168, numbers: ['INV-9'] })
    const d = await reuseDevice(BIZ, BR)
    expect(d).toMatchObject({ id: 'dev2', code: 'D02', status: 'active', numbers: ['INV-9'] })
    expect((await localDevice(BIZ, BR))?.id).toBe('dev2')
  })

  it('a refused re-registration leaves the revoked device as it was', async () => {
    const old = await seedDevice({ status: 'revoked' })
    api.register.mockRejectedValue({ message: 'app_error:device_limit_reached' })
    await expect(reuseDevice(BIZ, BR)).rejects.toBeTruthy()
    expect(await localDevice(BIZ, BR)).toEqual(old)
  })

  it('an active device is not registered again', async () => {
    const old = await seedDevice()
    expect(await reuseDevice(BIZ, BR)).toEqual(old)
    expect(api.register).not.toHaveBeenCalled()
  })

  it('offline selling ends after the allowed hours', async () => {
    const now = new Date('2026-12-26T12:00:00Z')
    const d = await seedDevice({ last_online_at: '2026-12-26T00:00:00Z', offline_max_hours: 168 })
    expect(offlineHoursLeft(d, now)).toBe(156)
    expect(offlineBlock(d, now)).toBeNull()
    expect(offlineBlock(d, new Date('2027-01-03T00:00:01Z'))).toBe('offline_expired')
    expect(offlineBlock(undefined, now)).toBe('offline_not_ready')
    expect(offlineBlock({ ...d, numbers: [] }, now)).toBe('offline_numbers_exhausted')
  })
})

describe('outbox', () => {
  it('uses each number once and never queues the same sale twice', async () => {
    await seedDevice()
    const a = await queueOfflineSale(sale('s1'), { grand_total: '1.500', change: '0.500', user_id: 'u1' })
    const again = await queueOfflineSale(sale('s1'), { grand_total: '1.500', change: '0.500', user_id: 'u1' })
    const b = await queueOfflineSale(sale('s2'), { grand_total: '1.500', change: '0.000', user_id: 'u1' })
    expect([a.invoice_number, again.invoice_number, b.invoice_number]).toEqual(['INV-1', 'INV-1', 'INV-2'])
    expect(a).toMatchObject({ offline: true, change: '0.500' })
    await expect(queueOfflineSale(sale('s3'), { grand_total: '1', change: '0', user_id: 'u1' })).rejects.toMatchObject({
      key: 'offline_numbers_exhausted',
    })
    const rows = await listOutbox(BIZ)
    expect(rows).toHaveLength(2)
    expect(rows[0].payload).toMatchObject({ offline: true, device_id: 'dev1', invoice_number: rows[0].invoice_number })
    expect((await localDevice(BIZ, BR))?.numbers).toEqual([])
  })

  it('refuses without a ready device', async () => {
    await expect(queueOfflineSale(sale('s1'), { grand_total: '1', change: '0', user_id: 'u1' })).rejects.toMatchObject({
      key: 'offline_not_ready',
    })
    expect(await listOutbox(BIZ)).toEqual([])
  })
})

describe('sync engine', () => {
  it('syncs, backs off on network errors and flags rejected sales', async () => {
    await seedDevice({ numbers: ['INV-1', 'INV-2', 'INV-3', 'INV-4'] })
    const t = Date.parse('2026-12-26T09:00:00Z')
    for (const [i, id] of ['s1', 's2', 's3'].entries())
      await queueOfflineSale(sale(id), {
        grand_total: '1.500',
        change: '0',
        user_id: 'u1',
        now: new Date(t + i * 1000),
      })
    await queueOfflineSale(sale('other'), { grand_total: '1', change: '0', user_id: 'u2', now: new Date(t + 9000) })

    api.createSale
      .mockResolvedValueOnce({ id: 's1', invoice_number: 'INV-1', grand_total: '1.500', change: '0', replayed: false, flags: [] })
      .mockRejectedValueOnce({ message: 'app_error:device_revoked' })
      .mockRejectedValueOnce({ message: 'TypeError: Failed to fetch' })
    const onSynced = vi.fn()
    const r = await syncOutbox(BIZ, 'u1', { now: () => t + 60_000, onSynced })
    expect(r).toEqual({ synced: 1, failed: 1, attention: 1 })
    expect(onSynced).toHaveBeenCalledTimes(1)
    // The same id and idempotency key are sent, with the device's number and time.
    expect(api.createSale.mock.calls[0][0]).toMatchObject({
      id: 's1',
      idempotency_key: 'k-s1',
      offline: true,
      invoice_number: 'INV-1',
    })

    const byId = Object.fromEntries((await listOutbox(BIZ)).map((e) => [e.id, e]))
    expect(byId.s1).toMatchObject({ state: 'synced', result: { invoice_number: 'INV-1' } })
    expect(byId.s2).toMatchObject({ state: 'requires_attention', last_error: 'device_revoked' })
    expect(byId.s3).toMatchObject({ state: 'failed', last_error: 'network', attempts: 1 })
    expect(byId.s3.next_attempt_at).toBeGreaterThan(t + 60_000)
    // Another cashier's sale waits for them.
    expect(byId.other.state).toBe('pending')

    // Not due yet: nothing is sent. Later it is.
    api.createSale.mockReset()
    await syncOutbox(BIZ, 'u1', { now: () => t + 60_500 })
    expect(api.createSale).not.toHaveBeenCalled()
    api.createSale.mockResolvedValue({ id: 's3', invoice_number: 'INV-3', grand_total: '1.500', change: '0', replayed: true })
    await syncOutbox(BIZ, 'u1', { now: () => t + 10 * 60_000 })
    expect((await db.outbox.get('s3'))?.state).toBe('synced')
    // The device's last contact moves forward with each successful sync.
    expect((await localDevice(BIZ, BR))?.last_online_at).toBe(new Date(t + 10 * 60_000).toISOString())

    // A sale that needs attention is sent again only after a manual retry.
    await syncOutbox(BIZ, 'u1', { now: () => t + 20 * 60_000 })
    expect(api.createSale).toHaveBeenCalledTimes(1)
    await retryEntry('s2')
    await syncOutbox(BIZ, 'u1', { now: () => t + 20 * 60_000 })
    expect(api.createSale).toHaveBeenCalledTimes(2)
  })

  it('after a restart, sales left "sending" go back to waiting; old synced ones are removed', async () => {
    await seedDevice()
    await queueOfflineSale(sale('s1'), { grand_total: '1', change: '0', user_id: 'u1' })
    await queueOfflineSale(sale('s2'), { grand_total: '1', change: '0', user_id: 'u1', now: new Date('2026-10-01T00:00:00Z') })
    await db.outbox.update('s1', { state: 'synchronizing' })
    await db.outbox.update('s2', { state: 'synced', synced_at: '2026-10-01T00:00:00Z' })
    await recoverOutbox(Date.parse('2026-12-26T00:00:00Z'))
    const rows = await listOutbox(BIZ)
    expect(rows.map((e) => [e.id, e.state])).toEqual([['s1', 'pending']])
  })

  it('backoff doubles and is capped at 5 minutes', () => {
    const none = () => 0
    expect([1, 2, 3, 4].map((n) => backoffMs(n, none))).toEqual([2000, 4000, 8000, 16000])
    expect(backoffMs(20, none)).toBe(300_000)
    expect(backoffMs(1, () => 1)).toBe(2400)
  })
})
