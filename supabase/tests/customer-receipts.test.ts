import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/**
 * Phase 6a: payments received against customer credit, and customer statements.
 */

let db: PGlite
let owner: string, cashier: string, ownerB: string
let biz: string, bizB: string, branch: string, pcs: string, item: string

const uuid = () => crypto.randomUUID()
const as = <T>(user: string, fn: string, args: Record<string, unknown> = {}) => asUser(db, user, (tx) => rpc<T>(tx, fn, args))

interface Receipt {
  id: string
  number: string
  amount: string
  change: string
  balance: string
  allocations: { sale_id: string; invoice_number: string; amount: string }[]
  replayed: boolean
}
interface Statement {
  balance: string
  open_invoices: { sale_id: string; open: string; collected: string }[]
  entries: { kind: string; debit: string | null; credit: string | null; balance: string }[]
  receipts: { id: string; status: string; allocations: unknown[] }[]
}

const newCustomer = (name: string) => as<string>(owner, 'save_customer', { p: { business_id: biz, name } })
const balanceOf = async (customer: string) =>
  (
    await asUser(db, owner, (tx) =>
      tx.query<{ balance: string }>('select balance from public.customer_balances($1, array[$2]::uuid[])', [biz, customer]),
    )
  ).rows[0]?.balance ?? '0.000'

/** A 10.000 sale with `paid` paid now and the rest on credit. */
const creditSale = (customer: string, paid = '0', user = owner) =>
  as<{ id: string }>(user, 'create_sale', {
    p: {
      business_id: biz,
      branch_id: branch,
      idempotency_key: uuid(),
      customer_id: customer,
      lines: [{ product_id: item, quantity: '1' }],
      payments: paid === '0' ? [] : [{ method: 'card', amount: paid }],
    },
  })

const receive = (customer: string, amount: string, extra: Record<string, unknown> = {}, user = owner) =>
  as<Receipt>(user, 'receive_customer_payment', {
    p: {
      id: uuid(),
      business_id: biz,
      branch_id: branch,
      customer_id: customer,
      idempotency_key: uuid(),
      method: 'card',
      amount,
      ...extra,
    },
  })

beforeAll(async () => {
  db = await createDb()
  const admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  cashier = await createUser(db, { email: 'cashier-rcv@example.test' })
  ownerB = await createUser(db)
  biz = await registerApprovedBusiness(db, owner, admin)
  bizB = await registerApprovedBusiness(db, ownerB, admin)
  await db.query('update public.subscriptions set max_users = 20 where business_id = $1', [biz])
  const token = await as<string>(owner, 'create_invitation', {
    p_business: biz,
    p_email: 'cashier-rcv@example.test',
    p_role_code: 'cashier',
  })
  await as(cashier, 'accept_invitation', { p_token: token })
  branch = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [biz])).rows[0].id
  pcs = (await db.query<{ id: string }>(`select id from public.units where code = 'pcs' and business_id is null`)).rows[0].id
  await as(owner, 'update_business_settings', { p_business: biz, p_settings: { require_cash_session: false } })
  item = (
    await as<{ id: string }>(owner, 'save_product', {
      p: {
        business_id: biz,
        sku: 'SVC',
        name_en: 'Service',
        unit_id: pcs,
        selling_price: '10.000',
        tax_code: 'ZERO',
        track_stock: false,
      },
    })
  ).id
})

describe('receiving customer payments', () => {
  it('pays the oldest invoices first and lowers the balance', async () => {
    const c = await newCustomer('Salim')
    const a = await creditSale(c)
    const b = await creditSale(c, '4.000')
    expect(await balanceOf(c)).toBe('16.000')

    const r = await receive(c, '12.500', { reference: 'TRX-1' })
    expect(r.number).toMatch(/^RCV-\d{4}-\d{5}$/)
    expect(r.balance).toBe('3.500')
    expect(r.allocations.map((x) => [x.sale_id, x.amount])).toEqual([
      [a.id, '10.000'],
      [b.id, '2.500'],
    ])
    expect(await balanceOf(c)).toBe('3.500')

    const st = await as<Statement>(owner, 'customer_statement', { p_business: biz, p_customer: c })
    expect(st.balance).toBe('3.500')
    expect(st.open_invoices.map((o) => [o.sale_id, o.open, o.collected])).toEqual([[b.id, '3.500', '2.500']])
    expect(st.entries.map((e) => [e.kind, e.debit, e.credit, e.balance])).toEqual([
      ['invoice', '10.000', null, '10.000'],
      ['invoice', '6.000', null, '16.000'],
      ['receipt', null, '12.500', '3.500'],
    ])
  })

  it('cannot take more than the customer owes; a retry with the same key is not counted twice', async () => {
    const c = await newCustomer('Nasser')
    await creditSale(c)
    await expect(receive(c, '10.001')).rejects.toThrow(/amount_exceeds_balance/)
    await expect(receive(c, '0')).rejects.toThrow(/invalid_amount/)
    await expect(receive(c, '1.0005')).rejects.toThrow(/invalid_amount/)
    const key = uuid()
    const first = await receive(c, '4.000', { idempotency_key: key })
    const again = await receive(c, '4.000', { idempotency_key: key })
    expect(again).toMatchObject({ id: first.id, number: first.number, replayed: true })
    expect(await balanceOf(c)).toBe('6.000')
  })

  it('cash goes into the open drawer, with change for the amount handed over', async () => {
    await as(owner, 'update_business_settings', { p_business: biz, p_settings: { require_cash_session: true } })
    const c = await newCustomer('Huda')
    await creditSale(c)
    await expect(receive(c, '5.000', { method: 'cash' }, cashier)).rejects.toThrow(/cash_session_required/)
    const session = await as<string>(cashier, 'open_cash_session', {
      p_business: biz,
      p_branch: branch,
      p_opening_float: '5.000',
    })
    const r = await receive(c, '5.000', { method: 'cash', tendered: '20.000' }, cashier)
    expect(r.change).toBe('15.000')
    const sum = await as<Record<string, string>>(cashier, 'cash_session_summary', { p_session: session })
    expect(sum.cash_sales).toBe('5.000')
    expect(sum.expected_cash).toBe('10.000')
    await as(owner, 'update_business_settings', { p_business: biz, p_settings: { require_cash_session: false } })
  })

  it('a voided receipt restores the balance; an invoice with receipts cannot be voided until then', async () => {
    const c = await newCustomer('Fatma')
    const s = await creditSale(c)
    const r = await receive(c, '10.000')
    expect(await balanceOf(c)).toBe('0.000')
    await expect(as(owner, 'void_sale', { p: { sale_id: s.id, reason: 'Wrong item', idempotency_key: uuid() } })).rejects.toThrow(
      /invoice_has_receipts/,
    )
    await expect(as(cashier, 'void_customer_receipt', { p_receipt: r.id, p_reason: 'x' })).rejects.toThrow(/forbidden/)
    await expect(as(owner, 'void_customer_receipt', { p_receipt: r.id, p_reason: ' ' })).rejects.toThrow(/reason_required/)
    await as(owner, 'void_customer_receipt', { p_receipt: r.id, p_reason: 'Cheque bounced' })
    await expect(as(owner, 'void_customer_receipt', { p_receipt: r.id, p_reason: 'again' })).rejects.toThrow(/already_voided/)
    expect(await balanceOf(c)).toBe('10.000')
    const st = await as<Statement>(owner, 'customer_statement', { p_business: biz, p_customer: c })
    expect(st.entries.map((e) => e.kind)).toEqual(['invoice', 'receipt', 'receipt_void'])
    expect(st.receipts[0].status).toBe('voided')
    // Now the invoice can be voided; the credit note clears the balance.
    await as(owner, 'void_sale', { p: { sale_id: s.id, reason: 'Wrong item', idempotency_key: uuid() } })
    expect(await balanceOf(c)).toBe('0.000')
  })

  it('cashiers can collect; other businesses and unknown customers are refused', async () => {
    const c = await newCustomer('Khalid')
    await creditSale(c)
    await receive(c, '1.000', {}, cashier)
    await expect(
      as(ownerB, 'receive_customer_payment', {
        p: { business_id: biz, branch_id: branch, customer_id: c, idempotency_key: uuid(), method: 'card', amount: '1' },
      }),
    ).rejects.toThrow(/forbidden/)
    await expect(as(ownerB, 'customer_statement', { p_business: biz, p_customer: c })).rejects.toThrow(/forbidden/)
    await expect(receive(uuid(), '1.000')).rejects.toThrow(/customer_not_found/)
    const seen = await asUser(db, ownerB, (tx) => tx.query('select 1 from public.customer_receipts'))
    expect(seen.rows).toHaveLength(0)
    expect(bizB).not.toBe(biz)
  })

  it('the owner overview and sales summary count only what is still open', async () => {
    const c = await newCustomer('Zahra')
    await creditSale(c)
    await receive(c, '7.000')
    expect(await balanceOf(c)).toBe('3.000')
    const dash = await as<{ credit: { outstanding: string } }>(owner, 'owner_dashboard', { p_business: biz })
    const total = (
      await asUser(db, owner, (tx) =>
        tx.query<{ t: string }>(
          'select sum(balance::numeric)::text t from public.customer_balances($1) where balance::numeric > 0',
          [biz],
        ),
      )
    ).rows[0].t
    expect(dash.credit.outstanding).toBe(total)
    const today = (await db.query<{ d: string }>('select app.business_today($1)::text d', [biz])).rows[0].d
    const summary = await as<{ outstanding: string }>(owner, 'sales_summary', { p_business: biz, p_from: today, p_to: today })
    expect(summary.outstanding).toBe(total)
  })
})

describe('payments locked to chosen invoices', () => {
  it('pays exactly the invoices picked, and the parts must add up', async () => {
    const c = await newCustomer('Picked')
    const a = await creditSale(c)
    const b = await creditSale(c)
    const r = await receive(c, '4.000', { allocations: [{ sale_id: b.id, amount: '4.000' }] })
    expect(r.allocations.map((x) => [x.sale_id, x.amount])).toEqual([[b.id, '4.000']])
    const st = await as<Statement>(owner, 'customer_statement', { p_business: biz, p_customer: c })
    expect(st.open_invoices.map((o) => [o.sale_id, o.open])).toEqual([
      [a.id, '10.000'],
      [b.id, '6.000'],
    ])
    await expect(receive(c, '5.000', { allocations: [{ sale_id: b.id, amount: '4.000' }] })).rejects.toThrow(
      /allocation_mismatch/,
    )
    await expect(receive(c, '7.000', { allocations: [{ sale_id: b.id, amount: '7.000' }] })).rejects.toThrow(/invalid_allocation/)
    const other = await creditSale(await newCustomer('Someone else'))
    await expect(receive(c, '1.000', { allocations: [{ sale_id: other.id, amount: '1.000' }] })).rejects.toThrow(
      /invalid_allocation/,
    )
  })
})

describe('statements for a period', () => {
  it('customer: opening balance before the period, entries inside it, closing at the end', async () => {
    const c = await newCustomer('Period')
    await creditSale(c)
    await receive(c, '3.000')
    const today = (await db.query<{ d: string }>('select app.business_today($1)::text d', [biz])).rows[0].d
    const now = await as<Statement & { period: { opening: string; closing: string } }>(owner, 'customer_statement', {
      p_business: biz,
      p_customer: c,
      p_from: today,
      p_to: today,
    })
    expect(now.period).toMatchObject({ opening: '0.000', closing: '7.000' })
    expect(now.entries.map((e) => e.balance)).toEqual(['10.000', '7.000'])
    const later = await as<Statement & { period: { opening: string; closing: string } }>(owner, 'customer_statement', {
      p_business: biz,
      p_customer: c,
      p_from: '2099-01-01',
      p_to: '2099-01-31',
    })
    expect(later.period).toMatchObject({ opening: '7.000', closing: '7.000' })
    expect(later.entries).toEqual([])
    await expect(
      as(owner, 'customer_statement', { p_business: biz, p_customer: c, p_from: today, p_to: '2000-01-01' }),
    ).rejects.toThrow(/invalid_date_range/)
  })

  it('supplier: purchases, returns and payments with a running balance', async () => {
    const supplier = await asUser(db, owner, async (tx) => {
      const r = await tx.query<{ id: string }>(
        `insert into public.suppliers (business_id, name) values ($1, 'Oman Wholesale') returning id`,
        [biz],
      )
      return r.rows[0].id
    })
    const stocked = (
      await as<{ id: string }>(owner, 'save_product', {
        p: { business_id: biz, sku: 'BOXES', name_en: 'Boxes', unit_id: pcs, selling_price: '2', tax_code: 'ZERO' },
      })
    ).id
    const purchase = await as<string>(owner, 'save_purchase', {
      p: {
        business_id: biz,
        branch_id: branch,
        supplier_id: supplier,
        lines: [{ product_id: stocked, quantity: '10', unit_cost: '1', tax_code: 'ZERO' }],
      },
    })
    await as(owner, 'post_purchase', { p_purchase: purchase })
    const today = (await db.query<{ d: string }>('select app.business_today($1)::text d', [biz])).rows[0].d
    await as(owner, 'record_supplier_payment', {
      p: {
        business_id: biz,
        supplier_id: supplier,
        amount: '4.000',
        method: 'bank_transfer',
        paid_at: today,
        idempotency_key: uuid(),
      },
    })
    const st = await as<{
      balance: string
      period: { opening: string; closing: string }
      entries: { kind: string; debit: string | null; credit: string | null; balance: string }[]
    }>(owner, 'supplier_statement', { p_business: biz, p_supplier: supplier, p_from: today, p_to: today })
    expect(st.balance).toBe('6.000')
    expect(st.entries.map((e) => [e.kind, e.debit, e.credit, e.balance])).toEqual([
      ['purchase', '10.000', null, '10.000'],
      ['payment', null, '4.000', '6.000'],
    ])
    await expect(as(cashier, 'supplier_statement', { p_business: biz, p_supplier: supplier })).rejects.toThrow(/forbidden/)
  })
})
