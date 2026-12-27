import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/**
 * Phase 5: devices, reserved invoice numbers and offline sales sent later (docs/OFFLINE_SYNC.md).
 */

let db: PGlite
let owner: string, cashier: string, ownerB: string
let biz: string, bizB: string, branch: string, pcs: string, cable: string

const uuid = () => crypto.randomUUID()
const as = <T>(user: string, fn: string, args: Record<string, unknown> = {}) => asUser(db, user, (tx) => rpc<T>(tx, fn, args))

interface Device {
  id: string
  device_code: string
  offline_max_hours: number
}
interface Pool {
  status: string
  numbers: string[]
}
interface SaleResult {
  id: string
  invoice_number: string
  grand_total: string
  replayed: boolean
  flags?: string[]
}

const onHand = async (product: string) =>
  (
    await db.query<{ on_hand: string }>(
      'select on_hand::text from public.stock_balances where product_id = $1 and branch_id = $2',
      [product, branch],
    )
  ).rows[0]?.on_hand

/** An offline sale as the device sends it: its own number, price and time. */
const offlineSale = (
  user: string,
  device: string,
  number: string,
  extra: Record<string, unknown> = {},
  line: Record<string, unknown> = {},
) =>
  as<SaleResult>(user, 'create_sale', {
    p: {
      id: uuid(),
      business_id: biz,
      branch_id: branch,
      idempotency_key: uuid(),
      offline: true,
      device_id: device,
      invoice_number: number,
      device_created_at: new Date(Date.now() - 3 * 3600_000).toISOString(),
      lines: [{ product_id: cable, quantity: '2', unit_price: '1.500', ...line }],
      payments: [{ method: 'cash', amount: '3.000' }],
      expected_total: '3.000',
      ...extra,
    },
  })

beforeAll(async () => {
  db = await createDb()
  const admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  cashier = await createUser(db, { email: 'cashier-off@example.test' })
  ownerB = await createUser(db)
  biz = await registerApprovedBusiness(db, owner, admin)
  bizB = await registerApprovedBusiness(db, ownerB, admin)
  // These tests register many tills; the device limit itself is tested in device-limit.test.ts.
  for (const b of [biz, bizB])
    await as(admin, 'admin_set_limits', { p_business: b, p_max_users: 20, p_max_branches: 5, p_max_devices: 50 })
  await db.query('update public.subscriptions set max_users = 20, max_branches = 5 where business_id = $1', [biz])
  const token = await as<string>(owner, 'create_invitation', {
    p_business: biz,
    p_email: 'cashier-off@example.test',
    p_role_code: 'cashier',
  })
  await as(cashier, 'accept_invitation', { p_token: token })
  branch = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [biz])).rows[0].id
  pcs = (await db.query<{ id: string }>(`select id from public.units where code = 'pcs' and business_id is null`)).rows[0].id
  cable = (
    await as<{ id: string }>(owner, 'save_product', {
      p: { business_id: biz, sku: 'CBL', name_en: 'Cable', unit_id: pcs, selling_price: '1.500', tax_code: 'ZERO' },
    })
  ).id
  // require_cash_session stays at its default (on): offline cash sales are accepted without a drawer.
})

describe('devices and number pools', () => {
  it('registers devices with their own codes and reserves numbers from the invoice series', async () => {
    const d1 = await as<Device>(cashier, 'register_device', { p_business: biz, p_branch: branch, p_label: 'Counter 1' })
    const d2 = await as<Device>(cashier, 'register_device', { p_business: biz, p_branch: branch, p_label: 'Counter 2' })
    expect([d1.device_code, d2.device_code]).toEqual(['D01', 'D02'])
    expect(d1.offline_max_hours).toBe(168)
    const p1 = await as<Pool>(cashier, 'reserve_invoice_numbers', { p_device: d1.id, p_count: 3 })
    const p2 = await as<Pool>(cashier, 'reserve_invoice_numbers', { p_device: d2.id, p_count: 2 })
    expect(p1.numbers).toHaveLength(3)
    expect(new Set([...p1.numbers, ...p2.numbers]).size).toBe(5) // never shared between devices
    // Topping up only adds what is missing.
    const again = await as<Pool>(cashier, 'reserve_invoice_numbers', { p_device: d1.id, p_count: 3 })
    expect(again.numbers).toEqual(p1.numbers)
    await expect(as(ownerB, 'reserve_invoice_numbers', { p_device: d1.id, p_count: 3 })).rejects.toThrow(/forbidden/)
    expect(bizB).not.toBe(biz)
  })
})

describe('offline sales', () => {
  it('applies once with the device number and date; a resend is a replay and stock moves once', async () => {
    const d = await as<Device>(cashier, 'register_device', { p_business: biz, p_branch: branch, p_label: 'Till' })
    const pool = await as<Pool>(cashier, 'reserve_invoice_numbers', { p_device: d.id, p_count: 2 })
    const before = Number((await onHand(cable)) ?? 0)
    const key = uuid()
    const id = uuid()
    const r = await offlineSale(cashier, d.id, pool.numbers[0], { id, idempotency_key: key })
    expect(r).toMatchObject({ invoice_number: pool.numbers[0], grand_total: '3.000', replayed: false, flags: [] })
    const again = await offlineSale(cashier, d.id, pool.numbers[0], { id, idempotency_key: key })
    expect(again).toMatchObject({ id, replayed: true })
    expect(Number(await onHand(cable))).toBe(before - 2) // negative stock is fine; moved once
    const row = (
      await db.query<{ device_id: string; totals_verified: boolean; cash_session_id: string | null }>(
        'select device_id, totals_verified, cash_session_id from public.sales where id = $1',
        [id],
      )
    ).rows[0]
    expect(row).toEqual({ device_id: d.id, totals_verified: true, cash_session_id: null })
    // The number cannot be used again by another sale, nor a number from another device's pool.
    await expect(offlineSale(cashier, d.id, pool.numbers[0])).rejects.toThrow(/invalid_invoice_number/)
    await expect(offlineSale(cashier, d.id, 'INV-9999-999999')).rejects.toThrow(/invalid_invoice_number/)
  })

  it('the device price stands and is flagged; a deactivated item is still accepted', async () => {
    const d = await as<Device>(cashier, 'register_device', { p_business: biz, p_branch: branch, p_label: 'Phone' })
    const pool = await as<Pool>(cashier, 'reserve_invoice_numbers', { p_device: d.id, p_count: 2 })
    // Online, a cashier cannot sell below the catalog price.
    await expect(
      as(cashier, 'create_sale', {
        p: {
          business_id: biz,
          branch_id: branch,
          idempotency_key: uuid(),
          lines: [{ product_id: cable, quantity: '1', unit_price: '1.000' }],
          payments: [{ method: 'card', amount: '1.000' }],
        },
      }),
    ).rejects.toThrow(/discount_not_allowed/)
    const r = await offlineSale(
      cashier,
      d.id,
      pool.numbers[0],
      { payments: [{ method: 'card', amount: '2.000' }], expected_total: '2.000' },
      { unit_price: '1.000' },
    )
    expect(r.flags).toEqual(['price_differs'])
    await db.query('update public.products set is_active = false where id = $1', [cable])
    const r2 = await offlineSale(cashier, d.id, pool.numbers[1])
    expect(r2.replayed).toBe(false)
    await db.query('update public.products set is_active = true where id = $1', [cable])
  })

  it('a sale dated in the future uses the server time; a revoked device cannot send', async () => {
    const d = await as<Device>(cashier, 'register_device', { p_business: biz, p_branch: branch, p_label: 'Old tablet' })
    const pool = await as<Pool>(cashier, 'reserve_invoice_numbers', { p_device: d.id, p_count: 2 })
    const r = await offlineSale(cashier, d.id, pool.numbers[0], {
      device_created_at: new Date(Date.now() + 5 * 86400_000).toISOString(),
    })
    expect(r.flags).toEqual(['clock_ahead'])
    const date = (
      await db.query<{ ok: boolean }>(
        'select business_date = app.business_today(business_id) ok from public.sales where id = $1',
        [r.id],
      )
    ).rows[0]
    expect(date.ok).toBe(true)

    await expect(as(cashier, 'revoke_device', { p_device: d.id })).rejects.toThrow(/forbidden/)
    await as(owner, 'revoke_device', { p_device: d.id })
    await expect(offlineSale(cashier, d.id, pool.numbers[1])).rejects.toThrow(/device_revoked/)
    const pool2 = await as<Pool>(cashier, 'reserve_invoice_numbers', { p_device: d.id, p_count: 5 })
    expect(pool2).toMatchObject({ status: 'revoked', numbers: [] })
  })

  it('offline mode needs a registered device of this business and the device time', async () => {
    const d = await as<Device>(ownerB, 'register_device', {
      p_business: bizB,
      p_branch: (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [bizB])).rows[0].id,
      p_label: 'Other shop',
    })
    await expect(offlineSale(cashier, d.id, 'X')).rejects.toThrow(/device_not_registered/)
    const mine = await as<Device>(cashier, 'register_device', { p_business: biz, p_branch: branch, p_label: 'Mine' })
    await expect(offlineSale(cashier, mine.id, 'X', { device_created_at: null })).rejects.toThrow(/invalid_request/)
    // A device sells only for the branch it was registered at (its numbers belong to that branch).
    const second = (
      await db.query<{ id: string }>(
        `insert into public.branches (business_id, code, name_en) values ($1, 'B2', 'Second') returning id`,
        [biz],
      )
    ).rows[0].id
    const other = await as<Device>(owner, 'register_device', { p_business: biz, p_branch: second, p_label: 'B2 till' })
    const otherPool = await as<Pool>(owner, 'reserve_invoice_numbers', { p_device: other.id, p_count: 1 })
    await expect(offlineSale(owner, other.id, otherPool.numbers[0])).rejects.toThrow(/device_branch_mismatch/)
    await expect(as(cashier, 'register_device', { p_business: biz, p_branch: branch, p_label: ' ' })).rejects.toThrow(
      /invalid_device_label/,
    )
  })
})
