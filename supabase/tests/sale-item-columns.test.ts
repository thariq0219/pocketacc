import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/**
 * Migration 43: the columns the app reads from sale_items (apps/web/src/data/api/sales.ts, itemCols)
 * are all granted, for staff and owners alike; the cost snapshot stays hidden.
 */
const ITEM_COLS =
  'id, line_no, product_id, variant_id, sku, name_en, name_ar, quantity, unit_price, catalog_price, price_includes_vat, line_discount, invoice_discount, tax_code, tax_rate, line_gross, line_net, line_vat, line_total, modifiers, note'

let db: PGlite
let owner: string, cashier: string, biz: string, branch: string, saleId: string
const as = <T>(user: string, fn: string, args: Record<string, unknown> = {}) => asUser(db, user, (tx) => rpc<T>(tx, fn, args))

beforeAll(async () => {
  db = await createDb()
  const admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  cashier = await createUser(db, { email: 'till@example.test' })
  biz = await registerApprovedBusiness(db, owner, admin)
  branch = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [biz])).rows[0].id
  const pcs = (await db.query<{ id: string }>(`select id from public.units where code = 'pcs' and business_id is null`)).rows[0]
    .id
  const tok = await as<string>(owner, 'create_invitation', {
    p_business: biz,
    p_email: 'till@example.test',
    p_role_code: 'cashier',
  })
  await as(cashier, 'accept_invitation', { p_token: tok })
  await as(owner, 'update_business_settings', { p_business: biz, p_settings: { require_cash_session: false } })
  const p = await as<{ id: string }>(owner, 'save_product', {
    p: { business_id: biz, sku: 'CAKE', name_en: 'Cake', unit_id: pcs, selling_price: '2.000', track_stock: false },
  })
  saleId = (
    await as<{ id: string }>(cashier, 'create_sale', {
      p: {
        business_id: biz,
        branch_id: branch,
        idempotency_key: crypto.randomUUID(),
        lines: [{ product_id: p.id, quantity: '1' }],
        payments: [{ method: 'cash', amount: '2.000' }],
      },
    })
  ).id
})

describe('sale line columns', () => {
  it.each([
    ['cashier', () => cashier],
    ['owner', () => owner],
  ])('the %s can read every column the app shows', async (_who, user) => {
    const rows = await asUser(db, user(), (tx) =>
      tx.query<{ name_en: string }>(`select ${ITEM_COLS} from public.sale_items where sale_id = $1`, [saleId]),
    )
    expect(rows.rows.map((r) => r.name_en)).toEqual(['Cake'])
  })

  it('keeps the cost snapshot hidden', async () => {
    await expect(
      asUser(db, cashier, (tx) => tx.query('select unit_cost_snapshot from public.sale_items where sale_id = $1', [saleId])),
    ).rejects.toThrow(/permission denied/)
  })
})
