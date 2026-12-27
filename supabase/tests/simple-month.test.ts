import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/**
 * Simple accounts, end to end: three days of typed sales and bills for a VAT-registered shop,
 * reconciled against every report an owner or audit firm uses, and the supplier balances.
 */
let db: PGlite
let owner: string, biz: string, branch: string
const day: string[] = []
const suppliers: Record<string, string> = {}

const uuid = () => crypto.randomUUID()
const as = <T>(fn: string, args: Record<string, unknown> = {}) => asUser(db, owner, (tx) => rpc<T>(tx, fn, args))
const report = <T>(kind: string) => as<T>('business_report', { p_business: biz, p_kind: kind, p_from: day[0], p_to: day[2] })
const category = async (code: string) =>
  (await db.query<{ id: string }>('select id from public.expense_categories where code = $1 and business_id is null', [code]))
    .rows[0].id

beforeAll(async () => {
  db = await createDb()
  const admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  biz = await registerApprovedBusiness(db, owner, admin)
  await asUser(db, admin, (tx) => rpc(tx, 'admin_set_edition', { p_business: biz, p_edition: 'simple' }))
  await db.query("update public.businesses set vat_registered = true, vat_number = 'OM1100000001' where id = $1", [biz])
  branch = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [biz])).rows[0].id
  const rows = await db.query<{ d: string }>('select (app.business_today($1) - n)::text d from generate_series(2, 0, -1) n', [
    biz,
  ])
  day.push(...rows.rows.map((r) => r.d))

  // Sales typed in (VAT inside the totals): 157.500 and 63.000.
  await as('save_daily_sales', {
    p: { business_id: biz, branch_id: branch, business_date: day[0], cash: '105', card: '52.5', vat: '7.5' },
  })
  await as('save_daily_sales', {
    p: {
      business_id: biz,
      branch_id: branch,
      business_date: day[1],
      cash: '21',
      bank_transfer: '10.5',
      credit: '31.5',
      vat: '3',
    },
  })

  // Bills: goods on credit, rent paid by bank, electricity paid in cash.
  const bill = async (name: string, code: string, date: string, net: string, vat: string, paid?: string) => {
    const r = await as<{ supplier_id: string }>('save_bill', {
      p: {
        business_id: biz,
        branch_id: branch,
        supplier_name: name,
        supplier_vat_number: 'OM1100000001',
        invoice_date: date,
        category_id: await category(code),
        net,
        vat,
        idempotency_key: uuid(),
        ...(paid ? { paid: { method: paid } } : {}),
      },
    })
    suppliers[name] = r.supplier_id
  }
  await bill('Wholesaler', 'goods', day[0], '80', '4')
  await bill('Landlord', 'rent', day[1], '200', '0', 'bank_transfer')
  await bill('Oman Power', 'utilities', day[2], '40', '2', 'cash')
  await as('record_supplier_payment', {
    p: {
      business_id: biz,
      supplier_id: suppliers.Wholesaler,
      amount: '50',
      method: 'cash',
      paid_at: day[2],
      idempotency_key: uuid(),
    },
  })
})

describe('a Simple accounts month', () => {
  it('daily sales: typed totals count on their day, net of VAT', async () => {
    const r = await report<{ rows: { period: string; net: string; vat: string; total: string }[] }>('sales_by_day')
    expect(r.rows.map((x) => [x.period, x.net, x.vat, x.total])).toEqual([
      [day[0], '150.000', '7.500', '157.500'],
      [day[1], '60.000', '3.000', '63.000'],
    ])
  })

  it('payments by method: what was received; sales on credit are not a payment', async () => {
    const r = await report<{ rows: { method: string; net: string }[] }>('payments_by_method')
    expect(Object.fromEntries(r.rows.map((x) => [x.method, x.net]))).toEqual({
      cash: '126.000',
      card: '52.500',
      bank_transfer: '10.500',
    })
  })

  it('VAT summary: output from typed totals, input from bills', async () => {
    const r = await report<{ summary: { output_vat: string; input_vat: string; input_net: string; net_vat: string } }>(
      'vat_summary',
    )
    expect(r.summary).toMatchObject({ output_vat: '10.500', input_net: '320.000', input_vat: '6.000', net_vat: '4.500' })
  })

  it('purchases by supplier and the purchase register list every bill', async () => {
    const v = await report<{ rows: { name: string; net: string; vat: string; total: string }[] }>('purchases_by_vendor')
    expect(Object.fromEntries(v.rows.map((x) => [x.name, [x.net, x.vat, x.total]]))).toEqual({
      Wholesaler: ['80.000', '4.000', '84.000'],
      Landlord: ['200.000', '0.000', '200.000'],
      'Oman Power': ['40.000', '2.000', '42.000'],
    })
    const reg = await report<{ rows: { kind: string; supplier: string; total: string }[] }>('purchase_register')
    expect(reg.rows).toHaveLength(3)
    expect(reg.rows.every((x) => x.kind === 'bill')).toBe(true)
  })

  it('expenses by category and profit and loss', async () => {
    const c = await report<{ rows: { code: string; net: string; vat: string }[] }>('expenses_by_category')
    expect(c.rows.map((x) => [x.code, x.net, x.vat])).toEqual([
      ['goods', '80.000', '4.000'],
      ['rent', '200.000', '0.000'],
      ['utilities', '40.000', '2.000'],
    ])
    const pl = await report<{ summary: Record<string, unknown> }>('profit_and_loss')
    expect(pl.summary).toMatchObject({
      sales: '210.000',
      cost_of_sales: '80.000',
      gross_profit: '130.000',
      expenses_total: '240.000',
      net_profit: '-110.000',
    })
  })

  it('supplier balances: unpaid bills less payments', async () => {
    const rows = await asUser(db, owner, (tx) =>
      tx.query<{ supplier_id: string; balance: string }>('select supplier_id, balance::text from public.supplier_balances($1)', [
        biz,
      ]),
    )
    const by = Object.fromEntries(rows.rows.map((r) => [r.supplier_id, r.balance]))
    expect(Number(by[suppliers.Wholesaler])).toBe(34)
    expect(Number(by[suppliers.Landlord] ?? 0)).toBe(0)
    expect(Number(by[suppliers['Oman Power']] ?? 0)).toBe(0)
  })

  it('editing a day keeps one row; an edit from an old copy is refused', async () => {
    const again = await as<{ id: string; version: number }>('save_daily_sales', {
      p: { business_id: biz, branch_id: branch, business_date: day[0], cash: '110', card: '52.5', vat: '7.738', version: 1 },
    })
    expect(again.version).toBe(2)
    const n = await db.query<{ n: number }>('select count(*)::int n from public.daily_sales where business_id = $1', [biz])
    expect(n.rows[0].n).toBe(2)
    await expect(
      as('save_daily_sales', {
        p: { business_id: biz, branch_id: branch, business_date: day[0], cash: '1', version: 1 },
      }),
    ).rejects.toThrow(/stale_version/)
  })
})
