import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/**
 * Quick add from the sales screen (migration 25).
 */

let db: PGlite
let owner: string, cashier: string, stockist: string, outsider: string
let biz: string, branch: string

const uuid = () => crypto.randomUUID()
const as = <T>(user: string, fn: string, args: Record<string, unknown> = {}) => asUser(db, user, (tx) => rpc<T>(tx, fn, args))
const quickAdd = (user: string, p: Record<string, unknown>) =>
  as<{ id: string; sku: string }>(user, 'quick_add_product', { p: { business_id: biz, ...p } })

const invite = async (email: string, role: string) => {
  const user = await createUser(db, { email })
  const token = await as<string>(owner, 'create_invitation', { p_business: biz, p_email: email, p_role_code: role })
  await as(user, 'accept_invitation', { p_token: token })
  return user
}

beforeAll(async () => {
  db = await createDb()
  const admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  outsider = await createUser(db)
  biz = await registerApprovedBusiness(db, owner, admin)
  await registerApprovedBusiness(db, outsider, admin)
  await db.query('update public.subscriptions set max_users = 20 where business_id = $1', [biz])
  cashier = await invite('cashier-qa@example.test', 'cashier')
  stockist = await invite('stock-qa@example.test', 'inventory')
  branch = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [biz])).rows[0].id
  await as(owner, 'update_business_settings', { p_business: biz, p_settings: { require_cash_session: false } })
})

describe('quick add from the sales screen', () => {
  it('a cashier adds an item with its barcode and sells it straight away', async () => {
    const p = await quickAdd(cashier, { name_en: 'Rose Oud 50ml', selling_price: '12.500', barcode: '6291234567894' })
    expect(p.sku).toMatch(/^ROSE/i)
    const hit = await as<{ product_id: string }>(cashier, 'lookup_code', { p_business: biz, p_code: '6291234567894' })
    expect(hit.product_id).toBe(p.id)

    await as(cashier, 'create_sale', {
      p: {
        business_id: biz,
        branch_id: branch,
        idempotency_key: uuid(),
        lines: [{ product_id: p.id, quantity: '1' }],
        payments: [{ method: 'cash', amount: '12.500', tendered: '20.000' }],
      },
    })
    const stock = await db.query<{ on_hand: string }>('select on_hand::text from public.stock_balances where product_id = $1', [
      p.id,
    ])
    expect(stock.rows[0].on_hand).toBe('-1.000')
    const audit = await db.query<{ n: number }>(
      `select count(*)::int n from audit.audit_logs where action = 'product.quick_added' and entity_id = $1`,
      [p.id],
    )
    expect(audit.rows[0].n).toBe(1)
  })

  it('checks permission, name, price and duplicate barcodes', async () => {
    await expect(quickAdd(stockist, { name_en: 'X', selling_price: '1' })).resolves.toBeDefined() // product.write
    await expect(quickAdd(outsider, { name_en: 'X', selling_price: '1' })).rejects.toThrow(/forbidden/)
    await expect(quickAdd(cashier, { name_en: ' ', selling_price: '1' })).rejects.toThrow(/name_required/)
    await expect(quickAdd(cashier, { name_en: 'Y', selling_price: '1.0005' })).rejects.toThrow(/invalid_price/)
    await expect(quickAdd(cashier, { name_en: 'Y', selling_price: '-1' })).rejects.toThrow(/invalid_price/)
    await expect(quickAdd(cashier, { name_en: 'Z', selling_price: '2', barcode: '6291234567894' })).rejects.toThrow(
      /duplicate_barcode/,
    )
    // Nothing half-created by the failed attempt.
    const z = await db.query<{ n: number }>(
      `select count(*)::int n from public.products where business_id = $1 and name_en = 'Z'`,
      [biz],
    )
    expect(z.rows[0].n).toBe(0)
  })
})
