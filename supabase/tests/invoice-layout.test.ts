import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/**
 * Migration 42: a business's own A4 invoice layout (settings.invoice_layout).
 */

let db: PGlite
let owner: string, cashier: string, biz: string, branch: string

const uuid = () => crypto.randomUUID()
const as = <T>(user: string, fn: string, args: Record<string, unknown> = {}) => asUser(db, user, (tx) => rpc<T>(tx, fn, args))
const save = (user: string, invoice_layout: unknown) =>
  as<Record<string, unknown>>(user, 'update_business_settings', { p_business: biz, p_settings: { invoice_layout } })

const text = (extra: Record<string, unknown> = {}) => ({
  type: 'text',
  title_en: 'Bank details',
  title_ar: 'بيانات البنك',
  body_en: 'Bank Muscat 0123',
  body_ar: '',
  ...extra,
})
const layout = (extra: Record<string, unknown> = {}) => ({
  header: 'stacked',
  logo: 'l',
  text: 's',
  seller: { legal_name: false, address: true, mobile: true, cr: false },
  columns: { no: false, sku: true, unit_price: true, discount: false, net: true, vat: true },
  blocks: [{ type: 'signature' }, text(), { type: 'terms' }],
  ...extra,
})

beforeAll(async () => {
  db = await createDb()
  const admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  cashier = await createUser(db, { email: 'cashier-layout@example.test' })
  biz = await registerApprovedBusiness(db, owner, admin)
  branch = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [biz])).rows[0].id
  const token = await as<string>(owner, 'create_invitation', {
    p_business: biz,
    p_email: 'cashier-layout@example.test',
    p_role_code: 'cashier',
  })
  await as(cashier, 'accept_invitation', { p_token: token })
  await as(owner, 'update_business_settings', { p_business: biz, p_settings: { require_cash_session: false } })
})

describe('invoice layout setting', () => {
  it('saves a valid layout and clears it with null', async () => {
    const out = await save(owner, layout())
    expect(out.invoice_layout).toEqual(layout())
    const cleared = await save(owner, null)
    expect(cleared.invoice_layout).toBeNull()
  })

  it('rejects layouts outside the rules', async () => {
    const bad: unknown[] = [
      'split',
      [],
      layout({ header: 'left' }),
      layout({ logo: 'xl' }),
      layout({ text: 2 }),
      layout({ extra: true }),
      layout({ seller: { legal_name: true } }),
      layout({ seller: { legal_name: 'yes', address: true, mobile: true, cr: true } }),
      layout({ columns: { no: true, sku: true, unit_price: true, discount: true, net: true } }),
      layout({ blocks: {} }),
      layout({ blocks: [{ type: 'image' }] }),
      layout({ blocks: [{ type: 'terms' }, { type: 'terms' }] }),
      layout({ blocks: [{ type: 'signature', x: 1 }] }),
      layout({ blocks: [text({ title_en: 'x'.repeat(61) })] }),
      layout({ blocks: [text({ body_ar: 'x'.repeat(601) })] }),
      layout({ blocks: [text({ body_ar: 5 })] }),
      layout({ blocks: [{ type: 'text', title_en: '', title_ar: '', body_en: '' }] }),
      layout({ blocks: Array.from({ length: 5 }, () => text()) }),
      layout({
        blocks: [{ type: 'terms' }, { type: 'footer' }, { type: 'signature' }, ...Array.from({ length: 6 }, () => text())],
      }),
    ]
    for (const v of bad) await expect(save(owner, v), JSON.stringify(v)).rejects.toThrow(/invalid_setting/)
  })

  it('needs print settings permission', async () => {
    await expect(save(cashier, layout())).rejects.toThrow(/forbidden/)
  })

  it('reaches the public copy of an invoice', async () => {
    await save(owner, layout())
    const pcs = (await db.query<{ id: string }>(`select id from public.units where code = 'pcs' and business_id is null`)).rows[0]
      .id
    const product = await as<{ id: string }>(owner, 'save_product', {
      p: { business_id: biz, sku: 'LAY-1', name_en: 'Cable', unit_id: pcs, selling_price: '2.000', track_stock: false },
    })
    const sale = await as<{ id: string }>(owner, 'create_sale', {
      p: {
        business_id: biz,
        branch_id: branch,
        idempotency_key: uuid(),
        lines: [{ product_id: product.id, quantity: '1' }],
        payments: [{ method: 'cash', amount: '2.000' }],
      },
    })
    const token = (await db.query<{ public_token: string }>('select public_token from public.sales where id = $1', [sale.id]))
      .rows[0].public_token
    const doc = await asUser(db, null, (tx) =>
      rpc<{ business: { settings: Record<string, unknown> } }>(tx, 'public_document', { p_token: token }),
    )
    expect(doc.business.settings.invoice_layout).toEqual(layout())
  })
})
