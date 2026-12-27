import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/**
 * Phase 4: POS sales, payments, cash sessions, voids, proformas (spec §9, §10, §13).
 */

type Fixture = {
  name: string
  invoice_discount: string
  lines: unknown[]
  expect?: { lines: Record<string, string>[] } & Record<string, unknown>
  error?: string
}
const fixtures = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', '..', 'apps', 'web', 'src', 'domain', 'pricing.fixtures.json'), 'utf8'),
) as { cases: Fixture[]; errors: Fixture[] }

type SaleResult = { id: string; invoice_number: string; grand_total: string; change: string; replayed: boolean }

let db: PGlite
let admin: string, owner: string, cashier: string, ownerB: string
let biz: string, bizB: string, branch: string, branchB: string, pcs: string, kg: string
let inclusive: string, exclusive: string, loose: string, service: string, productB: string
let customer: string

const uuid = () => crypto.randomUUID()
const as = <T>(user: string, fn: string, args: Record<string, unknown> = {}) => asUser(db, user, (tx) => rpc<T>(tx, fn, args))

const onHand = async (product: string, br = branch) =>
  (
    await db.query<{ on_hand: string }>(
      'select on_hand::text from public.stock_balances where product_id = $1 and branch_id = $2',
      [product, br],
    )
  ).rows[0]?.on_hand

const sale = (user: string, p: Record<string, unknown>) =>
  as<SaleResult>(user, 'create_sale', {
    p: { business_id: biz, branch_id: branch, idempotency_key: uuid(), payments: [], ...p },
  })

const cashSale = (user: string, lines: unknown[], amount: string, extra: Record<string, unknown> = {}) =>
  sale(user, { lines, payments: [{ method: 'cash', amount, tendered: amount }], ...extra })

let skuCounter = 0
const product = async (business: string, owner_: string, overrides: Record<string, unknown> = {}) => {
  skuCounter += 1
  const r = await as<{ id: string }>(owner_, 'save_product', {
    p: {
      business_id: business,
      sku: `S4-${skuCounter}`,
      name_en: `Item ${skuCounter}`,
      name_ar: `صنف ${skuCounter}`,
      unit_id: pcs,
      selling_price: '1.050',
      purchase_price: '0.6000',
      ...overrides,
    },
  })
  return r.id
}

const opening = (business: string, br: string, user: string, product_id: string, quantity: string, unit_cost = '0.6000') =>
  as(user, 'post_stock_adjustment', {
    p: {
      business_id: business,
      branch_id: br,
      reason_code: 'opening',
      idempotency_key: uuid(),
      lines: [{ product_id, quantity, unit_cost }],
    },
  })

beforeAll(async () => {
  db = await createDb()
  admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  cashier = await createUser(db, { email: 'cashier4@example.test' })
  ownerB = await createUser(db)
  biz = await registerApprovedBusiness(db, owner, admin, { vat_number: `OM${Date.now().toString().slice(-10)}` })
  bizB = await registerApprovedBusiness(db, ownerB, admin)
  await db.query('update public.subscriptions set max_users = 20 where business_id = $1', [biz])
  const token = await as<string>(owner, 'create_invitation', {
    p_business: biz,
    p_email: 'cashier4@example.test',
    p_role_code: 'cashier',
  })
  await as(cashier, 'accept_invitation', { p_token: token })

  const id = async (sql: string, params: unknown[]) => (await db.query<{ id: string }>(sql, params)).rows[0].id
  branch = await id('select id from public.branches where business_id = $1', [biz])
  branchB = await id('select id from public.branches where business_id = $1', [bizB])
  pcs = await id(`select id from public.units where code = 'pcs' and business_id is null`, [])
  kg = await id(`select id from public.units where allows_decimal and business_id is null limit 1`, [])

  inclusive = await product(biz, owner)
  exclusive = await product(biz, owner, { selling_price: '2.000', price_includes_vat: false })
  loose = await product(biz, owner, { unit_id: kg, selling_price: '3.335', price_includes_vat: false })
  service = await product(biz, owner, { selling_price: '5.000', track_stock: false, tax_code: 'ZERO' })
  productB = await product(bizB, ownerB, { selling_price: '1.000' })
  await opening(biz, branch, owner, inclusive, '100')
  await opening(biz, branch, owner, exclusive, '100', '1.2000')
  await opening(biz, branch, owner, loose, '50', '2.0000')
  await opening(bizB, branchB, ownerB, productB, '10')

  customer = await as<string>(owner, 'save_customer', {
    p: { business_id: biz, name: 'Ahmed Al-Balushi', mobile: '+96899112233', vat_number: 'om9988776655' },
  })
})

describe('tax engine parity (app.price_cart runs the same fixtures as pricing.ts)', () => {
  for (const c of fixtures.cases) {
    it(c.name, async () => {
      const r = (
        await db.query<{ r: Record<string, unknown> & { lines: Record<string, string>[] } }>(
          'select app.price_cart($1::jsonb, $2::numeric) as r',
          [JSON.stringify(c.lines), c.invoice_discount],
        )
      ).rows[0].r
      const { lines, ...totals } = c.expect!
      expect(r.lines.map(({ gross, discount, net, vat, total }) => ({ gross, discount, net, vat, total }))).toEqual(lines)
      const { lines: _l, ...serverTotals } = r
      expect(serverTotals).toEqual(totals)
    })
  }
  for (const c of fixtures.errors) {
    it(`rejects: ${c.name}`, async () => {
      await expect(
        db.query('select app.price_cart($1::jsonb, $2::numeric)', [JSON.stringify(c.lines), c.invoice_discount]),
      ).rejects.toThrow(new RegExp(`app_error:${c.error}`))
    })
  }
})

describe('cash sessions', () => {
  it('cash sales need an open session; one open session per user and branch', async () => {
    await expect(cashSale(owner, [{ product_id: inclusive, quantity: '1' }], '1.050')).rejects.toThrow(/cash_session_required/)
    await as(owner, 'open_cash_session', { p_business: biz, p_branch: branch, p_opening_float: '20.000' })
    await expect(as(owner, 'open_cash_session', { p_business: biz, p_branch: branch, p_opening_float: '0' })).rejects.toThrow(
      /cash_session_already_open/,
    )
    await as(cashier, 'open_cash_session', { p_business: biz, p_branch: branch, p_opening_float: '10.000' })
  })

  it('card-only sales do not need a session when none is open', async () => {
    const other = await createUser(db, { email: 'cashier5@example.test' })
    const token = await as<string>(owner, 'create_invitation', {
      p_business: biz,
      p_email: 'cashier5@example.test',
      p_role_code: 'cashier',
    })
    await as(other, 'accept_invitation', { p_token: token })
    const r = await sale(other, {
      lines: [{ product_id: inclusive, quantity: '1' }],
      payments: [{ method: 'card', amount: '1.050', reference: 'AUTH123' }],
    })
    expect(r.grand_total).toBe('1.050')
  })
})

describe('create_sale', () => {
  it('prices on the server, decrements stock, numbers the invoice and gives change', async () => {
    const before = Number(await onHand(inclusive))
    const r = await sale(owner, {
      lines: [
        { product_id: inclusive, quantity: '2' },
        { product_id: exclusive, quantity: '1' },
      ],
      payments: [{ method: 'cash', amount: '4.200', tendered: '5.000' }],
      expected_total: '4.200',
    })
    expect(r.invoice_number).toMatch(/^INV-\d{4}-\d{6}$/)
    expect(r.change).toBe('0.800')
    expect(Number(await onHand(inclusive))).toBe(before - 2)

    const s = (
      await db.query<Record<string, string | boolean>>(
        `select subtotal::text, taxable_total::text, vat_total::text, grand_total::text, amount_paid::text,
                balance_due::text, payment_status, totals_verified from public.sales where id = $1`,
        [r.id],
      )
    ).rows[0]
    // 2 × 1.050 incl. (net 2.000 + VAT 0.100) + 2.000 excl. (VAT 0.100)
    expect(s).toEqual({
      subtotal: '4.100',
      taxable_total: '4.000',
      vat_total: '0.200',
      grand_total: '4.200',
      amount_paid: '4.200',
      balance_due: '0.000',
      payment_status: 'paid',
      totals_verified: true,
    })
    const items = await db.query<{ tax_code: string; unit_cost_snapshot: string }>(
      'select tax_code, unit_cost_snapshot::text from public.sale_items where sale_id = $1 order by line_no',
      [r.id],
    )
    expect(items.rows).toEqual([
      { tax_code: 'STD', unit_cost_snapshot: '0.6000' },
      { tax_code: 'STD', unit_cost_snapshot: '1.2000' },
    ])
    const pay = await db.query<{ tendered: string; change_given: string }>(
      'select tendered::text, change_given::text from public.sale_payments where sale_id = $1',
      [r.id],
    )
    expect(pay.rows).toEqual([{ tendered: '5.000', change_given: '0.800' }])
  })

  it('is idempotent: replaying the same key returns the first sale', async () => {
    const key = uuid()
    const p = { lines: [{ product_id: inclusive, quantity: '1' }], payments: [{ method: 'cash', amount: '1.050' }] }
    const a = await sale(owner, { ...p, idempotency_key: key })
    const stock = await onHand(inclusive)
    const b = await sale(owner, { ...p, idempotency_key: key })
    expect(b).toMatchObject({ id: a.id, invoice_number: a.invoice_number, replayed: true })
    expect(await onHand(inclusive)).toBe(stock)
  })

  it('rejects a client total that differs from the server', async () => {
    await expect(
      cashSale(owner, [{ product_id: inclusive, quantity: '1' }], '1.000', { expected_total: '1.000' }),
    ).rejects.toThrow(/totals_mismatch/)
  })

  it('cashiers cannot override prices or discount; owners can', async () => {
    await expect(cashSale(cashier, [{ product_id: inclusive, quantity: '1', unit_price: '0.500' }], '0.500')).rejects.toThrow(
      /discount_not_allowed/,
    )
    await expect(cashSale(cashier, [{ product_id: inclusive, quantity: '1', discount: '0.050' }], '1.000')).rejects.toThrow(
      /discount_not_allowed/,
    )
    await expect(
      cashSale(cashier, [{ product_id: inclusive, quantity: '1' }], '1.000', { invoice_discount: '0.050' }),
    ).rejects.toThrow(/discount_not_allowed/)
    const r = await cashSale(owner, [{ product_id: inclusive, quantity: '1', discount: '0.050' }], '1.000')
    expect(r.grand_total).toBe('1.000')
  })

  it('splits an invoice discount and supports split payments', async () => {
    const r = await sale(owner, {
      lines: [
        { product_id: exclusive, quantity: '1' },
        { product_id: exclusive, quantity: '2' },
      ],
      invoice_discount: '0.300',
      payments: [
        { method: 'cash', amount: '3.000' },
        { method: 'card', amount: '2.985', reference: 'A1' },
      ],
    })
    // base 2.000 + 4.000, discount 0.100 / 0.200 → net 5.700, VAT 0.285
    expect(r.grand_total).toBe('5.985')
  })

  it('credit needs a customer and records the balance', async () => {
    await expect(sale(owner, { lines: [{ product_id: exclusive, quantity: '1' }] })).rejects.toThrow(/credit_requires_customer/)
    const r = await sale(owner, {
      lines: [{ product_id: exclusive, quantity: '5' }],
      customer_id: customer,
      payments: [{ method: 'cash', amount: '4.000' }],
    })
    const s = (
      await db.query<{ balance_due: string; payment_status: string; customer_snapshot: Record<string, string> }>(
        'select balance_due::text, payment_status, customer_snapshot from public.sales where id = $1',
        [r.id],
      )
    ).rows[0]
    expect(s.balance_due).toBe('6.500')
    expect(s.payment_status).toBe('partial')
    expect(s.customer_snapshot).toMatchObject({ name: 'Ahmed Al-Balushi', vat_number: 'OM9988776655' })
    const bal = await as<{ customer_id: string; balance: string }[]>(owner, 'customer_balances', { p_business: biz })
    expect(bal).toBeDefined()
  })

  it('rejects overpayment, bad payment methods and fractional pieces', async () => {
    await expect(cashSale(owner, [{ product_id: inclusive, quantity: '1' }], '2.000')).rejects.toThrow(/overpayment/)
    await expect(
      sale(owner, { lines: [{ product_id: inclusive, quantity: '1' }], payments: [{ method: 'cheque', amount: '1.050' }] }),
    ).rejects.toThrow(/invalid_payment_method/)
    await expect(cashSale(owner, [{ product_id: inclusive, quantity: '1.5' }], '1.575')).rejects.toThrow(/quantity_not_whole/)
    await expect(cashSale(owner, [], '0')).rejects.toThrow(/lines_required/)
  })

  it('sells decimal quantities and non-stock items', async () => {
    const r = await cashSale(
      owner,
      [
        { product_id: loose, quantity: '0.75' },
        { product_id: service, quantity: '1' },
      ],
      '7.626',
    )
    expect(r.grand_total).toBe('7.626') // 2.501 + 0.125 VAT, + 5.000 zero-rated
    expect(await onHand(loose)).toBe('49.250')
    const moves = await db.query('select 1 from public.inventory_movements where ref_id = $1', [r.id])
    expect(moves.rows).toHaveLength(1) // the service line is not stocked
  })

  it('a business that is not VAT registered charges no VAT', async () => {
    await as(ownerB, 'open_cash_session', { p_business: bizB, p_branch: branchB, p_opening_float: '0' })
    const r = await as<SaleResult>(ownerB, 'create_sale', {
      p: {
        business_id: bizB,
        branch_id: branchB,
        idempotency_key: uuid(),
        lines: [{ product_id: productB, quantity: '2' }],
        payments: [{ method: 'cash', amount: '2.000' }],
      },
    })
    expect(r.grand_total).toBe('2.000')
    const it = (
      await db.query<{ tax_code: string; line_vat: string }>(
        'select tax_code, line_vat::text from public.sale_items where sale_id = $1',
        [r.id],
      )
    ).rows[0]
    expect(it).toEqual({ tax_code: 'NONE', line_vat: '0.000' })
  })
})

describe('isolation and immutability', () => {
  it('blocks other tenants and foreign references', async () => {
    await expect(cashSale(ownerB, [{ product_id: inclusive, quantity: '1' }], '1.050')).rejects.toThrow(/forbidden/)
    await expect(cashSale(owner, [{ product_id: productB, quantity: '1' }], '1.000')).rejects.toThrow(/product_not_found/)
    await expect(
      as(ownerB, 'create_sale', {
        p: {
          business_id: bizB,
          branch_id: branchB,
          idempotency_key: uuid(),
          customer_id: customer,
          lines: [{ product_id: productB, quantity: '1' }],
        },
      }),
    ).rejects.toThrow(/customer_not_found/)
    const seen = await asUser(db, ownerB, (tx) => tx.query('select 1 from public.sales where business_id = $1', [biz]))
    expect(seen.rows).toHaveLength(0)
  })

  it('cashiers see only their own sales; owners see all', async () => {
    await cashSale(cashier, [{ product_id: inclusive, quantity: '1' }], '1.050')
    const mine = await asUser(db, cashier, (tx) =>
      tx.query<{ cashier_id: string }>('select cashier_id from public.sales where business_id = $1', [biz]),
    )
    expect(mine.rows.length).toBeGreaterThan(0)
    expect(mine.rows.every((r) => r.cashier_id === cashier)).toBe(true)
    const all = await asUser(db, owner, (tx) =>
      tx.query<{ cashier_id: string }>('select distinct cashier_id from public.sales where business_id = $1', [biz]),
    )
    expect(all.rows.length).toBeGreaterThan(1)
  })

  it('hides the cost snapshot and blocks direct writes', async () => {
    await expect(asUser(db, owner, (tx) => tx.query('select unit_cost_snapshot from public.sale_items limit 1'))).rejects.toThrow(
      /permission denied/,
    )
    const ok = await asUser(db, owner, (tx) => tx.query('select line_total from public.sale_items limit 1'))
    expect(ok.rows).toHaveLength(1)
    await expect(
      asUser(db, owner, (tx) => tx.query(`update public.sales set grand_total = 0 where business_id = $1`, [biz])),
    ).rejects.toThrow(/permission denied/)
    await expect(db.query(`update public.sales set notes = 'x' where business_id = $1`, [biz])).rejects.toThrow(
      /immutable_record/,
    )
    await expect(db.query(`delete from public.sale_items where business_id = $1`, [biz])).rejects.toThrow(/immutable_record/)
  })
})

describe('void_sale', () => {
  it('issues a credit note, refunds, restocks and marks the original', async () => {
    const r = await cashSale(owner, [{ product_id: inclusive, quantity: '3' }], '3.150')
    const stock = Number(await onHand(inclusive))
    const voidIt = (user: string, key = uuid()) =>
      as<SaleResult>(user, 'void_sale', { p: { sale_id: r.id, reason: 'Customer changed mind', idempotency_key: key } })

    await expect(voidIt(cashier)).rejects.toThrow(/forbidden/)
    const key = uuid()
    const cn = await voidIt(owner, key)
    expect(cn.invoice_number).toMatch(/^CN-\d{4}-\d{5}$/)
    expect((await voidIt(owner, key)).replayed).toBe(true)
    await expect(voidIt(owner)).rejects.toThrow(/already_voided/)
    expect(Number(await onHand(inclusive))).toBe(stock + 3)

    const rows = await db.query<{ doc_type: string; status: string; grand_total: string; amount_paid: string }>(
      `select doc_type, status, grand_total::text, amount_paid::text from public.sales where id in ($1, $2) order by doc_type desc`,
      [r.id, cn.id],
    )
    expect(rows.rows).toEqual([
      { doc_type: 'invoice', status: 'voided', grand_total: '3.150', amount_paid: '3.150' },
      { doc_type: 'credit_note', status: 'finalized', grand_total: '-3.150', amount_paid: '-3.150' },
    ])
    const refund = await db.query<{ amount: string }>('select amount::text from public.sale_payments where sale_id = $1', [cn.id])
    expect(refund.rows).toEqual([{ amount: '-3.150' }])
    await expect(as(owner, 'void_sale', { p: { sale_id: cn.id, reason: 'again', idempotency_key: uuid() } })).rejects.toThrow(
      /not_voidable/,
    )
  })

  it('only on the same business day and with a reason', async () => {
    const r = await cashSale(owner, [{ product_id: inclusive, quantity: '1' }], '1.050')
    await expect(as(owner, 'void_sale', { p: { sale_id: r.id, reason: '', idempotency_key: uuid() } })).rejects.toThrow(
      /reason_required/,
    )
    await db.exec(`set session_replication_role = replica`)
    await db.query(`update public.sales set business_date = business_date - 1 where id = $1`, [r.id])
    await db.exec(`set session_replication_role = origin`)
    await expect(as(owner, 'void_sale', { p: { sale_id: r.id, reason: 'Too late', idempotency_key: uuid() } })).rejects.toThrow(
      /void_window_passed/,
    )
  })
})

describe('closing a cash session', () => {
  it('computes expected cash from float, cash sales and refunds', async () => {
    const s = await createUser(db, { email: 'cashier6@example.test' })
    const token = await as<string>(owner, 'create_invitation', {
      p_business: biz,
      p_email: 'cashier6@example.test',
      p_role_code: 'manager',
    })
    await as(s, 'accept_invitation', { p_token: token })
    const session = await as<string>(s, 'open_cash_session', { p_business: biz, p_branch: branch, p_opening_float: '15.000' })
    await cashSale(s, [{ product_id: exclusive, quantity: '1' }], '2.100')
    await sale(s, { lines: [{ product_id: exclusive, quantity: '1' }], payments: [{ method: 'card', amount: '2.100' }] })
    const summary = await as<Record<string, string>>(s, 'close_cash_session', { p_session: session, p_counted: '17.000' })
    expect(summary).toMatchObject({
      opening_float: '15.000',
      cash_sales: '2.100',
      card: '2.100',
      expected_cash: '17.100',
      counted_cash: '17.000',
      variance: '-0.100',
      invoices: 2,
    })
    await expect(as(s, 'close_cash_session', { p_session: session, p_counted: '1' })).rejects.toThrow(/cash_session_closed/)
    await expect(as(cashier, 'cash_session_summary', { p_session: session })).rejects.toThrow(/forbidden/)
  })
})

describe('proformas', () => {
  it('converts once, keeping the prices approved on the proforma', async () => {
    const pf = await as<{ id: string; number: string; version: number }>(owner, 'save_proforma', {
      p: {
        business_id: biz,
        branch_id: branch,
        customer_id: customer,
        lines: [{ product_id: exclusive, quantity: '10', unit_price: '1.800' }],
      },
    })
    expect(pf.number).toMatch(/^PF-\d{4}-\d{5}$/)
    const lines = [{ product_id: exclusive, quantity: '10', unit_price: '1.800' }]
    // A cashier may convert at the proforma's price…
    const r = await cashSale(cashier, lines, '18.900', { proforma_id: pf.id })
    expect(r.grand_total).toBe('18.900')
    const status = (await db.query<{ status: string }>('select status from public.proformas where id = $1', [pf.id])).rows[0]
    expect(status.status).toBe('converted')
    // …but only once.
    await expect(cashSale(cashier, lines, '18.900', { proforma_id: pf.id })).rejects.toThrow(/proforma_already_converted/)
    await expect(as(owner, 'set_proforma_status', { p_proforma: pf.id, p_status: 'sent' })).rejects.toThrow(
      /invalid_status_transition/,
    )
  })

  it('cashiers save at catalog prices only and edits respect the version', async () => {
    await expect(
      as(cashier, 'save_proforma', {
        p: { business_id: biz, branch_id: branch, lines: [{ product_id: exclusive, quantity: '1', unit_price: '1.000' }] },
      }),
    ).rejects.toThrow(/discount_not_allowed/)
    const pf = await as<{ id: string; version: number }>(cashier, 'save_proforma', {
      p: { business_id: biz, branch_id: branch, lines: [{ product_id: exclusive, quantity: '1' }] },
    })
    const edit = { business_id: biz, branch_id: branch, id: pf.id, version: 1, lines: [{ product_id: exclusive, quantity: '2' }] }
    expect((await as<{ version: number }>(cashier, 'save_proforma', { p: edit })).version).toBe(2)
    await expect(as(cashier, 'save_proforma', { p: edit })).rejects.toThrow(/stale_or_not_draft/)
  })
})

describe('settings and reports', () => {
  it('accepts only whitelisted settings from permitted users', async () => {
    const s = await as<Record<string, unknown>>(owner, 'update_business_settings', {
      p_business: biz,
      p_settings: { receipt_paper: '58mm', receipt_footer_ar: 'شكراً لزيارتكم', require_cash_session: true },
    })
    expect(s).toMatchObject({ receipt_paper: '58mm', negative_stock: 'allow' })
    await expect(
      as(owner, 'update_business_settings', { p_business: biz, p_settings: { negative_stock: 'block' } }),
    ).rejects.toThrow(/invalid_setting/)
    await expect(as(owner, 'update_business_settings', { p_business: biz, p_settings: { receipt_paper: 'a5' } })).rejects.toThrow(
      /invalid_setting/,
    )
    await expect(
      as(cashier, 'update_business_settings', { p_business: biz, p_settings: { receipt_paper: '80mm' } }),
    ).rejects.toThrow(/forbidden/)
  })

  it('summarises sales by day and payment method', async () => {
    const today = (await db.query<{ d: string }>('select app.business_today($1)::text as d', [biz])).rows[0].d
    const sum = await as<Record<string, unknown>>(owner, 'sales_summary', { p_business: biz, p_from: today, p_to: today })
    const sales = (
      await db.query<{ n: string; total: string; vat: string }>(
        `select count(*) filter (where doc_type = 'invoice')::text n, sum(grand_total)::text total, sum(vat_total)::text vat
           from public.sales where business_id = $1 and business_date = $2`,
        [biz, today],
      )
    ).rows[0]
    expect(sum.invoices).toBe(Number(sales.n))
    expect(sum.net_sales).toBe(sales.total)
    expect(sum.vat_total).toBe(sales.vat)
    expect(Object.keys(sum.payments as object)).toEqual(expect.arrayContaining(['cash', 'card']))
    await expect(as(cashier, 'sales_summary', { p_business: biz, p_from: today, p_to: today })).rejects.toThrow(/forbidden/)
  })
})

describe('stock movement history (migration 41)', () => {
  it('a sale movement carries the invoice number and who sold', async () => {
    await db.query(`update public.profiles set full_name = 'Owner Four' where id = $1`, [owner])
    const s = await sale(owner, {
      lines: [{ product_id: exclusive, quantity: '1' }],
      payments: [{ method: 'card', amount: '2.100' }],
    })
    const mv = await as<{ items: { ref_table: string; ref_id: string; ref_number: string; user_name: string }[] }>(
      owner,
      'item_movements',
      { p_product: exclusive, p_limit: 5 },
    )
    expect(mv.items[0]).toMatchObject({ ref_table: 'sales', ref_id: s.id, ref_number: s.invoice_number, user_name: 'Owner Four' })
  })
})
