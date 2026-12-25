import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/**
 * Phase 4b: owner "lite" dashboard (owner_dashboard RPC).
 */

type Dashboard = {
  date: string
  today: Record<string, string | number>
  previous: { invoices: number; net_sales: string }
  payments: Record<string, string>
  week: { date: string; invoices: number; total: string }[]
  drawers: { expected_cash: string; closed_at: string | null; opened_by_name: string }[]
  low_stock: { count: number; out_of_stock: number; items: { product_id: string; on_hand: string }[] } | null
  credit: { outstanding: string; top: { name: string; balance: string }[] }
  voids: { amount: string; reason: string }[]
}

let db: PGlite
let owner: string, cashier: string, ownerB: string
let biz: string, bizB: string, branch: string
let low: string, out: string, plenty: string

const uuid = () => crypto.randomUUID()
const as = <T>(user: string, fn: string, args: Record<string, unknown> = {}) => asUser(db, user, (tx) => rpc<T>(tx, fn, args))
const dashboard = (user: string, business = biz, extra: Record<string, unknown> = {}) =>
  as<Dashboard>(user, 'owner_dashboard', { p_business: business, ...extra })

beforeAll(async () => {
  db = await createDb()
  const admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  cashier = await createUser(db, { email: 'cashier-dash@example.test' })
  ownerB = await createUser(db)
  biz = await registerApprovedBusiness(db, owner, admin)
  bizB = await registerApprovedBusiness(db, ownerB, admin)
  await db.query('update public.subscriptions set max_users = 20 where business_id = $1', [biz])
  const token = await as<string>(owner, 'create_invitation', {
    p_business: biz,
    p_email: 'cashier-dash@example.test',
    p_role_code: 'cashier',
  })
  await as(cashier, 'accept_invitation', { p_token: token })
  branch = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [biz])).rows[0].id
  const pcs = (await db.query<{ id: string }>(`select id from public.units where code = 'pcs' and business_id is null`)).rows[0]
    .id

  let n = 0
  const product = async (min_stock: string) => {
    n += 1
    return (
      await as<{ id: string }>(owner, 'save_product', {
        p: {
          business_id: biz,
          sku: `D-${n}`,
          name_en: `Dash ${n}`,
          name_ar: `صنف ${n}`,
          unit_id: pcs,
          selling_price: '1.050',
          purchase_price: '0.6000',
          min_stock,
        },
      })
    ).id
  }
  low = await product('5')
  out = await product('3')
  plenty = await product('2')
  await as(owner, 'post_stock_adjustment', {
    p: {
      business_id: biz,
      branch_id: branch,
      reason_code: 'opening',
      idempotency_key: uuid(),
      lines: [
        { product_id: low, quantity: '6', unit_cost: '0.6000' },
        { product_id: plenty, quantity: '50', unit_cost: '0.6000' },
      ],
    },
  })

  await as(owner, 'open_cash_session', { p_business: biz, p_branch: branch, p_opening_float: '10.000' })
  const sale = (p: Record<string, unknown>) =>
    as<{ id: string }>(owner, 'create_sale', {
      p: { business_id: biz, branch_id: branch, idempotency_key: uuid(), payments: [], ...p },
    })
  await sale({ lines: [{ product_id: low, quantity: '2' }], payments: [{ method: 'cash', amount: '2.100', tendered: '2.100' }] })
  const customer = await as<string>(owner, 'save_customer', {
    p: { business_id: biz, name: 'Salim Al-Harthy', mobile: '+96899001122' },
  })
  await sale({ lines: [{ product_id: low, quantity: '1' }], customer_id: customer })
  const v = await sale({ lines: [{ product_id: low, quantity: '1' }], payments: [{ method: 'cash', amount: '1.050' }] })
  await as(owner, 'void_sale', { p: { sale_id: v.id, reason: 'Wrong item', idempotency_key: uuid() } })
})

describe('owner_dashboard', () => {
  it('summarises the business day', async () => {
    const d = await dashboard(owner)
    expect(d.today).toMatchObject({
      invoices: 3,
      credit_notes: 1,
      net_sales: '3.150',
      on_credit: '1.050',
      average_sale: '1.050',
    })
    expect(d.previous).toEqual({ invoices: 0, net_sales: '0.000' })
    expect(d.payments).toEqual({ cash: '2.100' })
  })

  it('returns seven zero-filled days ending on the requested date', async () => {
    const d = await dashboard(owner)
    expect(d.week).toHaveLength(7)
    expect(d.week[6]).toEqual({ date: d.date, invoices: 3, total: '3.150' })
    expect(d.week.slice(0, 6).every((w) => w.total === '0.000' && w.invoices === 0)).toBe(true)

    const past = await dashboard(owner, biz, { p_date: '2020-01-10' })
    expect(past.date).toBe('2020-01-10')
    expect(past.today.invoices).toBe(0)
    expect(past.week[0].date).toBe('2020-01-04')
  })

  it('shows open drawers with expected cash', async () => {
    const d = await dashboard(owner)
    expect(d.drawers).toHaveLength(1)
    expect(d.drawers[0]).toMatchObject({ closed_at: null, expected_cash: '12.100' })
  })

  it('lists low stock, out of stock, credit and voids', async () => {
    const d = await dashboard(owner)
    expect(d.low_stock).toMatchObject({ count: 2, out_of_stock: 1 })
    expect(d.low_stock!.items.map((i) => i.product_id)).toEqual([out, low])
    expect(d.low_stock!.items.map((i) => i.product_id)).not.toContain(plenty)
    expect(d.credit).toEqual({
      outstanding: '1.050',
      top: [{ customer_id: expect.any(String), name: 'Salim Al-Harthy', balance: '1.050' }],
    })
    expect(d.voids).toHaveLength(1)
    expect(d.voids[0]).toMatchObject({ amount: '1.050', reason: 'Wrong item' })
  })

  it('is refused to cashiers and to other businesses', async () => {
    await expect(dashboard(cashier)).rejects.toThrow(/forbidden/)
    await expect(dashboard(ownerB)).rejects.toThrow(/forbidden/)
    const other = await dashboard(ownerB, bizB)
    expect(other.today.invoices).toBe(0)
    expect(other.low_stock!.count).toBe(0)
    expect(other.credit.outstanding).toBe('0.000')
  })

  it('rejects a branch of another business', async () => {
    const branchB = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [bizB])).rows[0].id
    await expect(dashboard(owner, biz, { p_branch: branchB })).rejects.toThrow(/forbidden/)
  })
})
