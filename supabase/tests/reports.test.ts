import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/**
 * Phase 6: reports (migration 26). Figures are reconciled across reports for the same seed:
 * sales 2 × 1.050 cash and 1 × 1.050 card, one item returned for cash;
 * purchase 10 × 0.400 + 5% VAT, then 2 returned to the supplier.
 */

let db: PGlite
let owner: string, cashier: string, stockist: string
let biz: string, branch: string, supplier: string, item: string, today: string

const uuid = () => crypto.randomUUID()
const as = <T>(user: string, fn: string, args: Record<string, unknown> = {}) => asUser(db, user, (tx) => rpc<T>(tx, fn, args))
type Row = Record<string, string | number | null>
const report = async (kind: string, user = owner, from = today, to = today) =>
  as<{ rows?: Row[]; summary?: Record<string, unknown>; error?: string; financial?: boolean }>(user, 'business_report', {
    p_business: biz,
    p_kind: kind,
    p_from: from,
    p_to: to,
  })

const sale = (lines: unknown[], payments: unknown[]) =>
  as<{ id: string }>(owner, 'create_sale', {
    p: { business_id: biz, branch_id: branch, idempotency_key: uuid(), lines, payments },
  })

beforeAll(async () => {
  db = await createDb()
  const admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  biz = await registerApprovedBusiness(db, owner, admin)
  await db.query('update public.subscriptions set max_users = 20 where business_id = $1', [biz])
  await db.query("update public.businesses set vat_registered = true, vat_number = 'OM1234567890' where id = $1", [biz])
  const invite = async (email: string, role: string) => {
    const u = await createUser(db, { email })
    const token = await as<string>(owner, 'create_invitation', { p_business: biz, p_email: email, p_role_code: role })
    await as(u, 'accept_invitation', { p_token: token })
    return u
  }
  cashier = await invite('cashier-rep@example.test', 'cashier')
  stockist = await invite('stock-rep@example.test', 'inventory')
  branch = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [biz])).rows[0].id
  today = (await db.query<{ d: string }>('select app.business_today($1)::text d', [biz])).rows[0].d
  const pcs = (await db.query<{ id: string }>(`select id from public.units where code = 'pcs' and business_id is null`)).rows[0]
    .id
  await as(owner, 'update_business_settings', { p_business: biz, p_settings: { require_cash_session: false } })
  supplier = (
    await db.query<{ id: string }>(
      `insert into public.suppliers (business_id, name, vat_number) values ($1, 'Gulf Supplies', 'OM1100223344') returning id`,
      [biz],
    )
  ).rows[0].id
  item = (
    await as<{ id: string }>(owner, 'save_product', {
      p: { business_id: biz, sku: 'REP-1', name_en: 'Charger', unit_id: pcs, selling_price: '1.050' },
    })
  ).id

  const purchase = await as<string>(owner, 'save_purchase', {
    p: {
      business_id: biz,
      branch_id: branch,
      supplier_id: supplier,
      invoice_date: today,
      supplier_invoice_no: 'GS-501',
      lines: [{ product_id: item, quantity: '10', unit_cost: '0.4000' }],
    },
  })
  await as(owner, 'post_purchase', { p_purchase: purchase })
  const pItem = (await db.query<{ id: string }>('select id from public.purchase_items where purchase_id = $1', [purchase]))
    .rows[0].id
  await as(owner, 'post_purchase_return', {
    p: {
      business_id: biz,
      branch_id: branch,
      supplier_id: supplier,
      purchase_id: purchase,
      idempotency_key: uuid(),
      lines: [{ purchase_item_id: pItem, quantity: '2' }],
    },
  })

  const s1 = await sale([{ product_id: item, quantity: '2' }], [{ method: 'cash', amount: '2.100', tendered: '5.000' }])
  await sale([{ product_id: item, quantity: '1' }], [{ method: 'card', amount: '1.050' }])
  await as(owner, 'return_sale', {
    p: { sale_id: s1.id, idempotency_key: uuid(), reason: 'Faulty', lines: [{ line_no: 1, quantity: '1' }] },
  })
})

describe('reports', () => {
  it('daily and monthly sales count returns on the day they happen', async () => {
    const day = await report('sales_by_day')
    expect(day.rows).toEqual([{ period: today, invoices: 2, returns: '1.050', net: '2.000', vat: '0.100', total: '2.100' }])
    const month = await report('sales_by_month')
    expect(month.rows).toEqual([expect.objectContaining({ period: today.slice(0, 7), total: '2.100' })])
    const cashier_ = await report('sales_by_cashier')
    expect(cashier_.rows).toEqual([expect.objectContaining({ user_id: owner, invoices: 2, total: '2.100' })])
  })

  it('product and category sales show cost and profit to financial roles only', async () => {
    const prod = await report('sales_by_product')
    expect(prod.rows).toEqual([
      expect.objectContaining({
        sku: 'REP-1',
        quantity: '2.000',
        net: '2.000',
        vat: '0.100',
        total: '2.100',
        cost: '0.800',
        profit: '1.200',
      }),
    ])
    const cat = await report('sales_by_category')
    expect(cat.rows).toEqual([expect.objectContaining({ name_en: '', total: '2.100', profit: '1.200' })])
  })

  it('payments by method are money in and out, refunds included', async () => {
    const pay = await report('payments_by_method')
    expect(pay.rows).toEqual([
      { method: 'card', count: 1, received: '1.050', refunded: '0.000', net: '1.050' },
      { method: 'cash', count: 2, received: '2.100', refunded: '1.050', net: '1.050' },
    ])
  })

  it('purchases by vendor and the purchase register give the audit figures', async () => {
    const vendors = await report('purchases_by_vendor')
    expect(vendors.rows).toEqual([
      {
        supplier_id: supplier,
        name: 'Gulf Supplies',
        vat_number: 'OM1100223344',
        invoices: 1,
        net: '3.200',
        vat: '0.160',
        total: '3.360',
        returns: '0.840',
      },
    ])
    const reg = await report('purchase_register')
    expect(reg.rows?.map((r) => [r.kind, r.supplier_invoice_no, r.net, r.vat, r.total])).toEqual([
      ['purchase', 'GS-501', '4.000', '0.200', '4.200'],
      ['purchase_return', null, '-0.800', '-0.040', '-0.840'],
    ])
  })

  it('the VAT summary is output VAT by rate less input VAT', async () => {
    const vat = await report('vat_summary')
    expect(vat.summary).toEqual({
      output: [{ tax_code: 'STD', rate: '5.000', taxable: '2.000', vat: '0.100' }],
      output_vat: '0.100',
      input_net: '3.200',
      input_vat: '0.160',
      net_vat: '-0.060',
    })
  })

  it('checks access and the date range', async () => {
    expect(await report('sales_by_day', cashier)).toEqual({ error: 'forbidden' })
    expect(await report('vat_summary', stockist)).toEqual({ error: 'forbidden' })
    expect(await report('no_such_report')).toEqual({ error: 'unknown_report' })
    expect(await report('sales_by_day', owner, today, '2000-01-01')).toEqual({ error: 'invalid_date_range' })
    // Another business sees nothing of this one.
    const other = await createUser(db)
    expect(await report('sales_by_day', other)).toEqual({ error: 'forbidden' })
  })
})
