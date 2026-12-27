import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/**
 * Simple accounts edition (migration 27): bills without stock, expense categories, daily sales
 * totals, and the edition switch.
 */
let db: PGlite
let admin: string, owner: string, cashier: string
let biz: string, branch: string, today: string, goods: string, rent: string

const uuid = () => crypto.randomUUID()
const as = <T>(user: string, fn: string, args: Record<string, unknown> = {}) => asUser(db, user, (tx) => rpc<T>(tx, fn, args))
const category = async (code: string) =>
  (await db.query<{ id: string }>('select id from public.expense_categories where code = $1 and business_id is null', [code]))
    .rows[0].id
const bill = (p: Record<string, unknown>, user = owner) =>
  as<{ id: string; number: string; supplier_id: string; total: string; replayed: boolean }>(user, 'save_bill', {
    p: {
      business_id: biz,
      branch_id: branch,
      invoice_date: today,
      idempotency_key: uuid(),
      supplier_vat_number: 'OM1100000001',
      ...p,
    },
  })
const supplierBalance = async (supplier: string) =>
  (
    await asUser(db, owner, (tx) =>
      tx.query<{ balance: string }>('select balance from public.supplier_balances($1) where supplier_id = $2', [biz, supplier]),
    )
  ).rows[0]?.balance
const daily = (p: Record<string, unknown>, user = owner) =>
  as<{ id: string | null; version: number | null }>(user, 'save_daily_sales', {
    p: { business_id: biz, branch_id: branch, business_date: today, ...p },
  })

beforeAll(async () => {
  db = await createDb()
  admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  biz = await registerApprovedBusiness(db, owner, admin)
  await db.query('update public.subscriptions set max_users = 20 where business_id = $1', [biz])
  await db.query("update public.businesses set vat_registered = true, vat_number = 'OM1234567890' where id = $1", [biz])
  cashier = await createUser(db, { email: 'cashier-simple@example.test' })
  const token = await as<string>(owner, 'create_invitation', {
    p_business: biz,
    p_email: 'cashier-simple@example.test',
    p_role_code: 'cashier',
  })
  await as(cashier, 'accept_invitation', { p_token: token })
  branch = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [biz])).rows[0].id
  today = (await db.query<{ d: string }>('select app.business_today($1)::text d', [biz])).rows[0].d
  goods = await category('goods')
  rent = await category('rent')
  await as(owner, 'update_business_settings', { p_business: biz, p_settings: { require_cash_session: false } })
})

describe('simple accounts', () => {
  it('the platform admin switches the edition; members see it', async () => {
    await expect(as(owner, 'admin_set_edition', { p_business: biz, p_edition: 'simple' })).rejects.toThrow(/forbidden/)
    expect(await as(admin, 'admin_set_edition', { p_business: biz, p_edition: 'simple' })).toBe('simple')
    await expect(as(admin, 'admin_set_edition', { p_business: biz, p_edition: 'lite' })).rejects.toThrow(/invalid_edition/)
    const m = await asUser(db, cashier, (tx) =>
      tx.query<{ edition: string }>('select edition from public.my_memberships() where business_id = $1', [biz]),
    )
    expect(m.rows[0].edition).toBe('simple')
  })

  it('a bill on credit creates the supplier by name and raises what is owed', async () => {
    const b = await bill({
      supplier_name: 'Al Noor Trading',
      category_id: goods,
      net: '100.000',
      vat: '5.000',
      supplier_invoice_no: 'AN-9',
    })
    expect(b.number).toMatch(/^PUR-|^P/)
    expect(b.total).toBe('105.000')
    expect(await supplierBalance(b.supplier_id)).toBe('105.000')
    // Same name again: same supplier; the same supplier invoice number is refused.
    const again = await bill({ supplier_name: 'al noor trading', category_id: goods, net: '10.000' })
    expect(again.supplier_id).toBe(b.supplier_id)
    await expect(bill({ supplier_id: b.supplier_id, category_id: goods, net: '1', supplier_invoice_no: 'an-9' })).rejects.toThrow(
      /duplicate_supplier_invoice/,
    )
    // It is a purchase without lines: in the purchase register and VAT.
    const reg = await as<{ rows: { supplier_invoice_no: string | null; vat: string }[] }>(owner, 'business_report', {
      p_business: biz,
      p_kind: 'purchase_register',
      p_from: today,
      p_to: today,
    })
    expect(reg.rows.map((r) => r.supplier_invoice_no)).toContain('AN-9')
  })

  it('a bill paid now leaves nothing owed; voiding it removes both, and is audited', async () => {
    const b = await bill({
      supplier_name: 'Muscat Properties',
      category_id: rent,
      net: '300.000',
      paid: { method: 'bank_transfer' },
    })
    expect(await supplierBalance(b.supplier_id)).toBe('0.000')
    await expect(as(owner, 'void_bill', { p_purchase: b.id, p_reason: 'x' })).rejects.toThrow(/reason_required/)
    await as(owner, 'void_bill', { p_purchase: b.id, p_reason: 'Entered twice' })
    expect(await supplierBalance(b.supplier_id)).toBe('0.000')
    const st = await db.query<{ status: string }>('select status from public.purchases where id = $1', [b.id])
    expect(st.rows[0].status).toBe('cancelled')
    await expect(as(owner, 'void_bill', { p_purchase: b.id, p_reason: 'Again' })).rejects.toThrow(/not_voidable/)
  })

  it('a bill with a later payment cannot be voided; checks the input', async () => {
    const b = await bill({ supplier_name: 'Oman Oil', category_id: await category('transport'), net: '20.000', vat: '1.000' })
    await as(owner, 'record_supplier_payment', {
      p: {
        business_id: biz,
        supplier_id: b.supplier_id,
        purchase_id: b.id,
        amount: '21.000',
        method: 'cash',
        paid_at: today,
        idempotency_key: uuid(),
      },
    })
    await expect(as(owner, 'void_bill', { p_purchase: b.id, p_reason: 'Wrong' })).rejects.toThrow(/bill_has_payments/)
    await expect(bill({ supplier_name: 'X', category_id: rent, net: '0' })).rejects.toThrow(/invalid_amount/)
    await expect(bill({ supplier_name: 'X', category_id: rent, net: '1.0001' })).rejects.toThrow(/invalid_amount/)
    await expect(bill({ supplier_name: 'X', category_id: uuid(), net: '1' })).rejects.toThrow(/invalid_category/)
    await expect(bill({ supplier_name: 'X', category_id: rent, net: '1' }, cashier)).rejects.toThrow(/forbidden/)
    // Posted bills stay immutable.
    await expect(db.query('update public.purchases set grand_total = 1 where id = $1', [b.id])).rejects.toThrow(
      /immutable_record/,
    )
  })

  it('daily totals: one per branch-day, edited with a version, never on a day with app sales', async () => {
    const yesterday = (await db.query<{ d: string }>('select (app.business_today($1) - 1)::text d', [biz])).rows[0].d
    const d1 = await daily({ business_date: yesterday, cash: '120.500', card: '80.000', credit: '10.000', vat: '10.025' })
    expect(d1.version).toBe(1)
    await expect(daily({ business_date: yesterday, cash: '1', version: 7 })).rejects.toThrow(/stale_version/)
    const d2 = await daily({
      business_date: yesterday,
      cash: '125.000',
      card: '80.000',
      credit: '10.000',
      vat: '10.238',
      version: 1,
    })
    expect(d2).toEqual({ id: d1.id, version: 2 })
    await expect(daily({ business_date: yesterday, cash: '1', vat: '2' })).rejects.toThrow(/invalid_amount/)
    await expect(daily({ cash: '1' }, cashier)).rejects.toThrow(/forbidden/)

    // A sale on a day with typed totals is refused, and typed totals on a day with sales.
    const item = (
      await as<{ id: string }>(owner, 'save_product', {
        p: {
          business_id: biz,
          sku: 'SA-1',
          name_en: 'Item',
          unit_id: (await db.query<{ id: string }>(`select id from public.units where code = 'pcs' and business_id is null`))
            .rows[0].id,
          selling_price: '1.050',
        },
      })
    ).id
    await as(owner, 'create_sale', {
      p: {
        business_id: biz,
        branch_id: branch,
        idempotency_key: uuid(),
        lines: [{ product_id: item, quantity: '1' }],
        payments: [{ method: 'cash', amount: '1.050', tendered: '1.050' }],
      },
    })
    await expect(daily({ cash: '5' })).rejects.toThrow(/day_has_sales/)

    // Reports count the typed totals with the day's sales.
    const day = await as<{ rows: { period: string; total: string; vat: string }[] }>(owner, 'business_report', {
      p_business: biz,
      p_kind: 'sales_by_day',
      p_from: yesterday,
      p_to: today,
    })
    expect(day.rows).toEqual([
      expect.objectContaining({ period: yesterday, total: '215.000', vat: '10.238' }),
      expect.objectContaining({ period: today, total: '1.050' }),
    ])
    const pay = await as<{ rows: { method: string; net: string }[] }>(owner, 'business_report', {
      p_business: biz,
      p_kind: 'payments_by_method',
      p_from: yesterday,
      p_to: today,
    })
    expect(Object.fromEntries(pay.rows.map((r) => [r.method, r.net]))).toMatchObject({ cash: '126.050', card: '80.000' })

    // All zero removes the day.
    expect(await daily({ business_date: yesterday, version: 2 })).toEqual({ id: null, version: null })
  })

  it('the screens read daily totals and categories directly, only for their own business', async () => {
    const read = (user: string, sql: string, params: unknown[]) =>
      asUser(db, user, async (tx) => (await tx.query<Record<string, unknown>>(sql, params)).rows)
    const day = (await db.query<{ d: string }>('select (app.business_today($1) - 3)::text d', [biz])).rows[0].d
    await daily({ business_date: day, cash: '15.000' })
    const days = await read(owner, 'select business_date, total from public.daily_sales where business_id = $1', [biz])
    expect(days.length).toBeGreaterThan(0)
    const cats = await read(owner, 'select code from public.expense_categories where business_id is null or business_id = $1', [
      biz,
    ])
    expect(cats.map((c) => c.code)).toContain('rent')

    const outsider = await createUser(db)
    expect(await read(outsider, 'select 1 from public.daily_sales where business_id = $1', [biz])).toEqual([])
  })

  it('profit and loss: sales less cost of sales less expenses by category', async () => {
    const pl = await as<{ summary: Record<string, unknown> }>(owner, 'business_report', {
      p_business: biz,
      p_kind: 'profit_and_loss',
      p_from: today,
      p_to: today,
    })
    // Today: one app sale (1.000 net), goods bills 110.000, transport 20.000 (rent was voided).
    expect(pl.summary).toMatchObject({
      sales: '1.000',
      cost_of_sales: '110.000',
      gross_profit: '-109.000',
      expenses: [expect.objectContaining({ code: 'transport', amount: '20.000' })],
      expenses_total: '20.000',
      net_profit: '-129.000',
    })
    const cats = await as<{ rows: { code: string; net: string }[] }>(owner, 'business_report', {
      p_business: biz,
      p_kind: 'expenses_by_category',
      p_from: today,
      p_to: today,
    })
    expect(cats.rows.map((r) => [r.code, r.net])).toEqual([
      ['goods', '110.000'],
      ['transport', '20.000'],
    ])
  })

  it('a cost paid on the spot without VAT needs no supplier; unpaid or with VAT it does', async () => {
    const salary = await bill({ supplier_name: '', category_id: rent, net: '250.000', paid: { method: 'cash' } })
    const fee = await bill({ category_id: rent, net: '2.500', paid: { method: 'bank_transfer' } })
    expect(fee.supplier_id).toBe(salary.supplier_id)
    const sys = await db.query<{ name: string; is_system: boolean }>(
      'select name, is_system from public.suppliers where id = $1',
      [salary.supplier_id],
    )
    expect(sys.rows[0]).toEqual({ name: 'Paid directly', is_system: true })
    expect(await supplierBalance(salary.supplier_id)).toBe('0.000')

    await expect(bill({ supplier_name: '', category_id: rent, net: '1' })).rejects.toThrow(/supplier_needed_unpaid/)
    await expect(bill({ category_id: rent, net: '10', vat: '0.5', paid: { method: 'cash' } })).rejects.toThrow(
      /supplier_needed_vat/,
    )
    // The built-in supplier cannot be chosen by id, found by name, renamed or changed.
    await expect(bill({ supplier_id: salary.supplier_id, category_id: rent, net: '1' })).rejects.toThrow(/supplier_required/)
    const byName = await bill({ supplier_name: 'Paid directly', category_id: rent, net: '1' })
    expect(byName.supplier_id).not.toBe(salary.supplier_id)
    await asUser(db, owner, (tx) => tx.query("update public.suppliers set name = 'Mine' where id = $1", [salary.supplier_id]))
    expect(
      (await db.query<{ name: string }>('select name from public.suppliers where id = $1', [salary.supplier_id])).rows[0].name,
    ).toBe('Paid directly')
  })

  it('VAT on a bill needs the supplier VAT number, saved on the supplier; Omani numbers are OM + 10 digits', async () => {
    const p = { supplier_name: 'Gulf Packaging', category_id: goods, net: '40.000', vat: '2.000' }
    await expect(bill({ ...p, supplier_vat_number: null })).rejects.toThrow(/supplier_vat_number_required/)
    await expect(bill({ ...p, supplier_vat_number: 'OM12345' })).rejects.toThrow(/invalid_vat_number/)
    const b = await bill({ ...p, supplier_vat_number: ' om 1100 123456 ' })
    const s = await db.query<{ vat_number: string }>('select vat_number from public.suppliers where id = $1', [b.supplier_id])
    expect(s.rows[0].vat_number).toBe('OM1100123456')
    // Known now: later bills need no number, and a different one never overwrites it.
    await bill({ ...p, supplier_vat_number: null })
    await bill({ ...p, supplier_vat_number: 'OM9999999999' })
    expect(
      (await db.query<{ vat_number: string }>('select vat_number from public.suppliers where id = $1', [b.supplier_id])).rows[0]
        .vat_number,
    ).toBe('OM1100123456')
    // Without VAT nothing is asked; a supplier from another GCC country keeps the general format.
    await bill({ supplier_name: 'No VAT Shop', category_id: goods, net: '5', supplier_vat_number: null })
    await bill({ ...p, supplier_name: 'Dubai Traders', supplier_vat_number: '100123456700003' })
    // Saving a supplier directly checks the format too.
    await expect(
      asUser(db, owner, (tx) =>
        tx.query("insert into public.suppliers (business_id, name, vat_number) values ($1, 'Bad VAT', 'OM1')", [biz]),
      ),
    ).rejects.toThrow(/supplier_vat_number_format/)
  })
})
