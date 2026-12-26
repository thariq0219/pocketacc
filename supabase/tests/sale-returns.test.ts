import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/**
 * Phase 6: partial returns and refunds (migration 24).
 */

let db: PGlite
let owner: string, cashier: string
let biz: string, branch: string, pcs: string, stocked: string, service: string

interface ReturnResult {
  id: string
  invoice_number: string
  total: string
  credited: string
  refunded: string
  replayed: boolean
}
interface Returnable {
  open: string
  lines: { line_no: number; sold: string; returned: string; unit_total: string }[]
}

const uuid = () => crypto.randomUUID()
const as = <T>(user: string, fn: string, args: Record<string, unknown> = {}) => asUser(db, user, (tx) => rpc<T>(tx, fn, args))

const onHand = async (product: string) =>
  (await db.query<{ on_hand: string }>('select on_hand::text from public.stock_balances where product_id = $1', [product]))
    .rows[0]?.on_hand

const sale = (p: Record<string, unknown>) =>
  as<{ id: string; grand_total: string }>(owner, 'create_sale', {
    p: { business_id: biz, branch_id: branch, idempotency_key: uuid(), payments: [], ...p },
  })

const returnSale = (saleId: string, lines: unknown[], extra: Record<string, unknown> = {}, user = owner) =>
  as<ReturnResult>(user, 'return_sale', {
    p: { sale_id: saleId, idempotency_key: uuid(), reason: 'Customer changed mind', lines, ...extra },
  })

const grandTotal = async (id: string) =>
  (await db.query<{ g: string }>('select grand_total::text g from public.sales where id = $1', [id])).rows[0].g

const balanceOf = async (customer: string) =>
  (
    await asUser(db, owner, (tx) =>
      tx.query<{ balance: string }>('select balance from public.customer_balances($1, array[$2]::uuid[])', [biz, customer]),
    )
  ).rows[0]?.balance ?? '0.000'

beforeAll(async () => {
  db = await createDb()
  const admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  cashier = await createUser(db, { email: 'cashier-ret@example.test' })
  biz = await registerApprovedBusiness(db, owner, admin)
  await db.query('update public.subscriptions set max_users = 20 where business_id = $1', [biz])
  const token = await as<string>(owner, 'create_invitation', {
    p_business: biz,
    p_email: 'cashier-ret@example.test',
    p_role_code: 'cashier',
  })
  await as(cashier, 'accept_invitation', { p_token: token })
  branch = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [biz])).rows[0].id
  pcs = (await db.query<{ id: string }>(`select id from public.units where code = 'pcs' and business_id is null`)).rows[0].id
  await as(owner, 'update_business_settings', { p_business: biz, p_settings: { require_cash_session: false } })
  stocked = (
    await as<{ id: string }>(owner, 'save_product', {
      p: {
        business_id: biz,
        sku: 'RET-1',
        name_en: 'Perfume',
        unit_id: pcs,
        selling_price: '1.000',
        purchase_price: '0.4000',
      },
    })
  ).id
  service = (
    await as<{ id: string }>(owner, 'save_product', {
      p: {
        business_id: biz,
        sku: 'RET-SVC',
        name_en: 'Service',
        unit_id: pcs,
        selling_price: '10.000',
        tax_code: 'ZERO',
        track_stock: false,
      },
    })
  ).id
  await as(owner, 'post_stock_adjustment', {
    p: {
      business_id: biz,
      branch_id: branch,
      reason_code: 'opening',
      idempotency_key: uuid(),
      lines: [{ product_id: stocked, quantity: '50', unit_cost: '0.4000' }],
    },
  })
})

describe('returns and refunds', () => {
  it('returns part of a line in steps that add up exactly to the invoice, restocking each time', async () => {
    // 3 × 1.000 with a 0.100 invoice discount: amounts that do not split evenly into thirds.
    const s = await sale({
      lines: [{ product_id: stocked, quantity: '3' }],
      invoice_discount: '0.100',
      payments: [{ method: 'cash', amount: '2.900', tendered: '5.000' }],
    })
    const invoiceTotal = await grandTotal(s.id)
    expect(await onHand(stocked)).toBe('47.000')

    const r1 = await returnSale(s.id, [{ line_no: 1, quantity: '1' }])
    expect(r1.invoice_number).toMatch(/^CN-/)
    expect(r1.credited).toBe('0.000')
    expect(r1.refunded).toBe(r1.total)
    expect(await onHand(stocked)).toBe('48.000')

    const ret = await as<Returnable>(owner, 'returnable_lines', { p_sale: s.id })
    expect(ret.lines[0]).toMatchObject({ line_no: 1, sold: '3.000', returned: '1.000' })

    await expect(returnSale(s.id, [{ line_no: 1, quantity: '2.5' }])).rejects.toThrow(/return_exceeds_sold/)
    const r2 = await returnSale(s.id, [{ line_no: 1, quantity: '1' }])
    const r3 = await returnSale(s.id, [{ line_no: 1, quantity: '1' }])
    const sum = [r1, r2, r3].reduce((a, r) => a + Math.round(Number(r.total) * 1000), 0)
    expect(sum).toBe(Math.round(Number(invoiceTotal) * 1000))
    expect(await onHand(stocked)).toBe('50.000')
    await expect(returnSale(s.id, [{ line_no: 1, quantity: '0.001' }])).rejects.toThrow(/return_exceeds_sold/)

    // Refunds are recorded as negative cash payments on the credit notes.
    const refunds = await db.query<{ total: string }>(
      `select sum(sp.amount)::text total from public.sale_payments sp join public.sales r on r.id = sp.sale_id
        where r.original_sale_id = $1 and r.is_return`,
      [s.id],
    )
    expect(refunds.rows[0].total).toBe((-sum / 1000).toFixed(3))
  })

  it('damaged items are written off instead of going back on the shelf', async () => {
    const s = await sale({
      lines: [{ product_id: stocked, quantity: '2' }],
      payments: [{ method: 'card', amount: '2.000' }],
    })
    const before = await onHand(stocked)
    const r = await returnSale(s.id, [{ line_no: 1, quantity: '1', restock: false }], { refund_method: 'card' })
    expect(await onHand(stocked)).toBe(before)
    const moves = await db.query<{ movement_type: string; quantity: string }>(
      'select movement_type, quantity::text from public.inventory_movements where ref_id = $1 order by quantity desc',
      [r.id],
    )
    expect(moves.rows).toEqual([
      { movement_type: 'customer_return', quantity: '1.000' },
      { movement_type: 'damaged', quantity: '-1.000' },
    ])
    const pay = await db.query<{ method: string }>('select method from public.sale_payments where sale_id = $1', [r.id])
    expect(pay.rows).toEqual([{ method: 'card' }])
  })

  it('on a credit sale the return first lowers what the customer owes, then refunds the rest', async () => {
    const c = await as<string>(owner, 'save_customer', { p: { business_id: biz, name: 'Huda' } })
    // 2 × 10.000 on credit.
    const unpaid = await sale({ customer_id: c, lines: [{ product_id: service, quantity: '2' }] })
    expect(await balanceOf(c)).toBe('20.000')
    const r1 = await returnSale(unpaid.id, [{ line_no: 1, quantity: '1' }])
    expect([r1.total, r1.credited, r1.refunded]).toEqual(['10.000', '10.000', '0.000'])
    expect(await balanceOf(c)).toBe('10.000')
    const st = await as<{ balance: string; open_invoices: { sale_id: string; open: string }[] }>(owner, 'customer_statement', {
      p_business: biz,
      p_customer: c,
    })
    expect(st.balance).toBe('10.000')
    expect(st.open_invoices).toEqual([expect.objectContaining({ sale_id: unpaid.id, open: '10.000' })])

    // 2 × 10.000 with 15.000 paid: returning one clears the 5.000 owed and refunds 5.000.
    const part = await sale({
      customer_id: c,
      lines: [{ product_id: service, quantity: '2' }],
      payments: [{ method: 'cash', amount: '15.000', tendered: '15.000' }],
    })
    expect(await balanceOf(c)).toBe('15.000')
    const r2 = await returnSale(part.id, [{ line_no: 1, quantity: '1' }])
    expect([r2.total, r2.credited, r2.refunded]).toEqual(['10.000', '5.000', '5.000'])
    expect(await balanceOf(c)).toBe('10.000')
    expect((await as<Returnable>(owner, 'returnable_lines', { p_sale: part.id })).open).toBe('0.000')
  })

  it('a returned invoice can no longer be voided, and its public copy lists the returns', async () => {
    const s = await sale({
      lines: [{ product_id: stocked, quantity: '2' }],
      payments: [{ method: 'cash', amount: '2.000', tendered: '2.000' }],
    })
    const r = await returnSale(s.id, [{ line_no: 1, quantity: '1' }])
    await expect(as(owner, 'void_sale', { p: { sale_id: s.id, reason: 'Wrong item', idempotency_key: uuid() } })).rejects.toThrow(
      /invoice_has_returns/,
    )
    await returnSale(s.id, [{ line_no: 1, quantity: '1' }])

    const token = (await db.query<{ t: string }>('select public_token t from public.sales where id = $1', [s.id])).rows[0].t
    const doc = await asUser(db, null, (tx) =>
      rpc<{ credit_note: unknown; returns: { invoice_number: string }[] }>(tx, 'public_document', { p_token: token }),
    )
    expect(doc.credit_note).toBeNull()
    expect(doc.returns.map((x) => x.invoice_number)).toEqual([r.invoice_number, expect.stringMatching(/^CN-/)])
  })

  it('a void still reverses a whole invoice when nothing was returned', async () => {
    const s = await sale({
      lines: [{ product_id: stocked, quantity: '1' }],
      payments: [{ method: 'cash', amount: '1.000', tendered: '1.000' }],
    })
    await as(owner, 'void_sale', { p: { sale_id: s.id, reason: 'Wrong item', idempotency_key: uuid() } })
    await expect(returnSale(s.id, [{ line_no: 1, quantity: '1' }])).rejects.toThrow(/already_voided/)
  })

  it('checks permission, reason, lines, and replays a repeated request', async () => {
    const s = await sale({
      lines: [{ product_id: stocked, quantity: '2' }],
      payments: [{ method: 'cash', amount: '2.000', tendered: '2.000' }],
    })
    await expect(returnSale(s.id, [{ line_no: 1, quantity: '1' }], {}, cashier)).rejects.toThrow(/forbidden/)
    await expect(returnSale(s.id, [{ line_no: 1, quantity: '1' }], { reason: 'x' })).rejects.toThrow(/reason_required/)
    await expect(returnSale(s.id, [])).rejects.toThrow(/return_lines_required/)
    await expect(returnSale(s.id, [{ line_no: 9, quantity: '1' }])).rejects.toThrow(/return_line_not_found/)
    await expect(
      returnSale(s.id, [
        { line_no: 1, quantity: '1' },
        { line_no: 1, quantity: '1' },
      ]),
    ).rejects.toThrow(/return_line_repeated/)
    await expect(returnSale(s.id, [{ line_no: 1, quantity: '0' }])).rejects.toThrow(/invalid_quantity/)
    expect(await as(cashier, 'returnable_lines', { p_sale: s.id })).toBeNull()

    const key = uuid()
    const p = { sale_id: s.id, idempotency_key: key, reason: 'Faulty', lines: [{ line_no: 1, quantity: '1' }] }
    const first = await as<ReturnResult>(owner, 'return_sale', { p })
    const again = await as<ReturnResult>(owner, 'return_sale', { p })
    expect(again).toMatchObject({ id: first.id, total: first.total, replayed: true })
    expect((await as<Returnable>(owner, 'returnable_lines', { p_sale: s.id })).lines[0].returned).toBe('1.000')

    // Credit notes stay immutable.
    await expect(db.query('update public.sales set notes = $1 where id = $2', ['x', first.id])).rejects.toThrow(
      /immutable_record/,
    )
  })
})
