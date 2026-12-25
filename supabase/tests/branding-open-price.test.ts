import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/**
 * Phase 4c: open-price items, business logo and A4 document settings.
 */

let db: PGlite
let owner: string, cashier: string, stockist: string, ownerB: string
let biz: string, bizB: string, branch: string, pcs: string
let recharge: string, fixed: string

const uuid = () => crypto.randomUUID()
const as = <T>(user: string, fn: string, args: Record<string, unknown> = {}) => asUser(db, user, (tx) => rpc<T>(tx, fn, args))

const invite = async (user: string, email: string, role: string) => {
  const token = await as<string>(owner, 'create_invitation', { p_business: biz, p_email: email, p_role_code: role })
  await as(user, 'accept_invitation', { p_token: token })
}

const sale = (user: string, lines: unknown[], amount: string) =>
  as<{ id: string; grand_total: string }>(user, 'create_sale', {
    p: {
      business_id: biz,
      branch_id: branch,
      idempotency_key: uuid(),
      lines,
      payments: [{ method: 'card', amount }],
    },
  })

beforeAll(async () => {
  db = await createDb()
  const admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  cashier = await createUser(db, { email: 'cashier-op@example.test' })
  stockist = await createUser(db, { email: 'stock-op@example.test' })
  ownerB = await createUser(db)
  biz = await registerApprovedBusiness(db, owner, admin)
  bizB = await registerApprovedBusiness(db, ownerB, admin)
  await db.query('update public.subscriptions set max_users = 20 where business_id = $1', [biz])
  await invite(cashier, 'cashier-op@example.test', 'cashier')
  await invite(stockist, 'stock-op@example.test', 'inventory')
  branch = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [biz])).rows[0].id
  pcs = (await db.query<{ id: string }>(`select id from public.units where code = 'pcs' and business_id is null`)).rows[0].id
  await as(owner, 'update_business_settings', { p_business: biz, p_settings: { require_cash_session: false } })

  const product = async (sku: string, extra: Record<string, unknown>) =>
    (
      await as<{ id: string }>(owner, 'save_product', {
        p: { business_id: biz, sku, name_en: sku, unit_id: pcs, selling_price: '0', ...extra },
      })
    ).id
  recharge = await product('RECHARGE', { open_price: true, track_stock: false, tax_code: 'ZERO' })
  fixed = await product('CABLE', { selling_price: '1.500', track_stock: false })
})

describe('open-price items', () => {
  it('saves and returns the flag', async () => {
    const p = await as<{ open_price: boolean }>(owner, 'get_product', { p_product: recharge })
    expect(p.open_price).toBe(true)
    const list = await as<{ items: { sku: string; open_price: boolean }[] }>(owner, 'search_products', {
      p_business: biz,
      p_query: 'RECHARGE',
    })
    expect(list.items[0]).toMatchObject({ sku: 'RECHARGE', open_price: true })
    const f = await as<{ open_price: boolean }>(owner, 'get_product', { p_product: fixed })
    expect(f.open_price).toBe(false)
  })

  it('needs a price above zero at the sale', async () => {
    await expect(sale(cashier, [{ product_id: recharge, quantity: '1' }], '1.000')).rejects.toThrow(/price_required/)
    await expect(sale(cashier, [{ product_id: recharge, quantity: '1', unit_price: '0' }], '1.000')).rejects.toThrow(
      /price_required/,
    )
  })

  it('lets a cashier without discount rights enter the price', async () => {
    const r = await sale(cashier, [{ product_id: recharge, quantity: '2', unit_price: '5.000' }], '10.000')
    expect(r.grand_total).toBe('10.000')
    const item = (
      await db.query<{ unit_price: string; catalog_price: string }>(
        'select unit_price::text, catalog_price::text from public.sale_items where sale_id = $1',
        [r.id],
      )
    ).rows[0]
    expect(item).toEqual({ unit_price: '5.000', catalog_price: '5.000' })
  })

  it('still blocks price changes on normal items for a cashier', async () => {
    await expect(sale(cashier, [{ product_id: fixed, quantity: '1', unit_price: '1.000' }], '1.000')).rejects.toThrow(
      /discount_not_allowed/,
    )
  })
})

describe('document settings', () => {
  it('stores the logo and A4 design', async () => {
    const s = await as<Record<string, unknown>>(owner, 'update_business_settings', {
      p_business: biz,
      p_settings: {
        logo_path: `${biz}/branding/logo-1.png`,
        invoice_template: 'modern',
        invoice_accent: '#0F766E',
        invoice_terms_en: 'Bank: Bank Muscat 0123',
        invoice_terms_ar: 'البنك: بنك مسقط',
        receipt_show_logo: true,
      },
    })
    expect(s).toMatchObject({ invoice_template: 'modern', invoice_accent: '#0F766E', receipt_show_logo: true })
    const cleared = await as<Record<string, unknown>>(owner, 'update_business_settings', {
      p_business: biz,
      p_settings: { logo_path: null },
    })
    expect(cleared.logo_path).toBeNull()
  })

  it('rejects bad values', async () => {
    const bad = (p_settings: Record<string, unknown>) =>
      expect(as(owner, 'update_business_settings', { p_business: biz, p_settings })).rejects.toThrow(/invalid_setting/)
    await bad({ invoice_template: 'fancy' })
    await bad({ invoice_accent: 'red' })
    await bad({ invoice_accent: '#12345' })
    await bad({ invoice_terms_en: 'x'.repeat(601) })
    await bad({ logo_path: `${bizB}/branding/logo.png` })
    await bad({ logo_path: `${biz}/products/logo.png` })
    await bad({ logo_path: `${biz}/branding/../x.png` })
    await bad({ receipt_show_logo: 'yes' })
  })

  it('needs the right permission', async () => {
    await expect(
      as(cashier, 'update_business_settings', { p_business: biz, p_settings: { invoice_template: 'minimal' } }),
    ).rejects.toThrow(/forbidden/)
    await expect(
      as(stockist, 'update_business_settings', { p_business: biz, p_settings: { logo_path: `${biz}/branding/a.png` } }),
    ).rejects.toThrow(/forbidden/)
  })

  it('limits branding uploads to business.settings', async () => {
    const can = (user: string, name: string) =>
      asUser(db, user, async (tx) => (await tx.query<{ ok: boolean }>('select app.can_write_asset($1) as ok', [name])).rows[0].ok)
    expect(await can(owner, `${biz}/branding/logo.png`)).toBe(true)
    expect(await can(stockist, `${biz}/branding/logo.png`)).toBe(false)
    expect(await can(stockist, `${biz}/products/p.png`)).toBe(true)
    expect(await can(ownerB, `${biz}/branding/logo.png`)).toBe(false)
    expect(await can(owner, 'not-a-uuid/branding/logo.png')).toBe(false)
  })
})
