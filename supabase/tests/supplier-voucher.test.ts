import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/** Supplier payment vouchers (migration 30): PV numbers, the voucher, numbers on statements. */
let db: PGlite
let owner: string, cashier: string, biz: string, branch: string, today: string

type Voucher = {
  number: string
  amount: string
  method: string
  reference: string | null
  from_bill: boolean
  supplier: { name: string }
  purchase: { number: string; supplier_invoice_no: string | null } | null
  balance: string
}

const uuid = () => crypto.randomUUID()
const as = <T>(user: string, fn: string, args: Record<string, unknown> = {}) => asUser(db, user, (tx) => rpc<T>(tx, fn, args))

beforeAll(async () => {
  db = await createDb()
  const admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  biz = await registerApprovedBusiness(db, owner, admin)
  await db.query('update public.subscriptions set max_users = 20 where business_id = $1', [biz])
  cashier = await createUser(db, { email: 'cashier-pv@example.test' })
  const token = await as<string>(owner, 'create_invitation', {
    p_business: biz,
    p_email: 'cashier-pv@example.test',
    p_role_code: 'cashier',
  })
  await as(cashier, 'accept_invitation', { p_token: token })
  branch = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [biz])).rows[0].id
  today = (await db.query<{ d: string }>('select app.business_today($1)::text d', [biz])).rows[0].d
})

describe('supplier payment vouchers', () => {
  it('numbers each payment (also a bill paid at once) and prints the voucher', async () => {
    const cat = (await db.query<{ id: string }>(`select id from public.expense_categories where code = 'rent'`)).rows[0].id
    const b = await as<{ id: string; supplier_id: string; number: string }>(owner, 'save_bill', {
      p: {
        business_id: biz,
        branch_id: branch,
        invoice_date: today,
        idempotency_key: uuid(),
        supplier_name: 'Al Noor Properties',
        supplier_invoice_no: 'R-12',
        category_id: cat,
        net: '300.000',
        paid: { method: 'bank_transfer', reference: 'TRF-1' },
      },
    })
    const first = await as<string>(owner, 'record_supplier_payment', {
      p: { business_id: biz, supplier_id: b.supplier_id, amount: '0.500', method: 'cash', idempotency_key: uuid() },
    })
    const ids = (
      await db.query<{ id: string; number: string }>(
        'select id, number from public.supplier_payments where business_id = $1 order by number',
        [biz],
      )
    ).rows
    const year = today.slice(0, 4)
    expect(ids.map((r) => r.number)).toEqual([`PV-${year}-00001`, `PV-${year}-00002`])

    const fromBill = await as<Voucher>(owner, 'supplier_payment_voucher', { p_payment: ids[0].id })
    expect(fromBill).toMatchObject({
      number: `PV-${year}-00001`,
      amount: '300.000',
      method: 'bank_transfer',
      reference: 'TRF-1',
      from_bill: true,
      supplier: { name: 'Al Noor Properties' },
      purchase: { number: b.number, supplier_invoice_no: 'R-12' },
    })
    const v = await as<Voucher>(owner, 'supplier_payment_voucher', { p_payment: first })
    expect(v).toMatchObject({ number: `PV-${year}-00002`, amount: '0.500', purchase: null, balance: '-0.500' })
  })

  it('only people who handle purchases see a voucher', async () => {
    const id = (await db.query<{ id: string }>('select id from public.supplier_payments limit 1')).rows[0].id
    expect(await as(cashier, 'supplier_payment_voucher', { p_payment: id })).toBeNull()
    expect(await as(owner, 'supplier_payment_voucher', { p_payment: uuid() })).toBeNull()
  })

  it('the supplier statement shows the voucher number', async () => {
    const supplier = (await db.query<{ id: string }>('select id from public.suppliers where business_id = $1', [biz])).rows[0].id
    const st = await as<{ entries: { kind: string; number: string }[] }>(owner, 'supplier_statement', {
      p_business: biz,
      p_supplier: supplier,
    })
    expect(st.entries.filter((e) => e.kind === 'payment').map((e) => e.number)).toEqual([
      expect.stringMatching(/^PV-/),
      expect.stringMatching(/^PV-/),
    ])
  })

  it('numbers cannot be changed afterwards', async () => {
    await expect(
      asUser(db, owner, (tx) => tx.query(`update public.supplier_payments set number = 'X' where business_id = $1`, [biz])),
    ).rejects.toThrow()
  })
})
