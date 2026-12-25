import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/**
 * Phase 4f: SKUs made from the product name, and supplier invoice copies on purchases.
 */

let db: PGlite
let owner: string, cashier: string, stockist: string, ownerB: string
let biz: string, bizB: string, branch: string, pcs: string, supplier: string, product: string

const as = <T>(user: string, fn: string, args: Record<string, unknown> = {}) => asUser(db, user, (tx) => rpc<T>(tx, fn, args))

const invite = async (user: string, email: string, role: string) => {
  const token = await as<string>(owner, 'create_invitation', { p_business: biz, p_email: email, p_role_code: role })
  await as(user, 'accept_invitation', { p_token: token })
}

const save = (p: Record<string, unknown>) =>
  as<{ id: string }>(owner, 'save_product', { p: { business_id: biz, unit_id: pcs, selling_price: '1', ...p } })
const skuOf = async (id: string) =>
  (await db.query<{ sku: string }>('select sku from public.products where id = $1', [id])).rows[0].sku

const draft = () =>
  as<string>(owner, 'save_purchase', {
    p: {
      business_id: biz,
      branch_id: branch,
      supplier_id: supplier,
      lines: [{ product_id: product, quantity: '1', unit_cost: '1' }],
    },
  })
const path = (purchase: string, file = 'invoice.pdf') => `${biz}/purchases/${purchase}/${file}`
const attach = (user: string, purchase: string, extra: Record<string, unknown> = {}) =>
  as<{ id: string; path: string }>(user, 'add_purchase_attachment', {
    p_purchase: purchase,
    p_path: path(purchase),
    p_file_name: 'Supplier invoice.pdf',
    p_mime_type: 'application/pdf',
    p_size_bytes: 120_000,
    ...extra,
  })

beforeAll(async () => {
  db = await createDb()
  const admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  cashier = await createUser(db, { email: 'cashier-att@example.test' })
  stockist = await createUser(db, { email: 'stock-att@example.test' })
  ownerB = await createUser(db)
  biz = await registerApprovedBusiness(db, owner, admin)
  bizB = await registerApprovedBusiness(db, ownerB, admin)
  await db.query('update public.subscriptions set max_users = 20 where business_id = $1', [biz])
  await invite(cashier, 'cashier-att@example.test', 'cashier')
  await invite(stockist, 'stock-att@example.test', 'inventory')
  branch = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [biz])).rows[0].id
  pcs = (await db.query<{ id: string }>(`select id from public.units where code = 'pcs' and business_id is null`)).rows[0].id
  supplier = await asUser(db, owner, async (tx) => {
    const r = await tx.query<{ id: string }>(
      `insert into public.suppliers (business_id, name) values ($1, 'Muscat Traders') returning id`,
      [biz],
    )
    return r.rows[0].id
  })
  product = (await save({ sku: 'BOX', name_en: 'Box' })).id
})

describe('SKU from the product name', () => {
  it('a blank SKU is made from the English name and kept unique', async () => {
    const a = await save({ name_en: 'USB-C cable 1 m' })
    const b = await save({ sku: '  ', name_en: 'usb c cable 1m!' })
    const c = await save({ name_en: 'USB-C cable 1 m' })
    expect(await skuOf(a.id)).toBe('USB-C-CABLE-1-M')
    expect(await skuOf(b.id)).toBe('USB-C-CABLE-1M')
    expect(await skuOf(c.id)).toBe('USB-C-CABLE-1-M-2')
  })

  it('names without Latin letters get ITEM codes; long names are cut to 30 characters', async () => {
    const ar = await save({ name_en: 'شاحن سريع' })
    const ar2 = await save({ name_en: 'كابل' })
    expect(await skuOf(ar.id)).toBe('ITEM')
    expect(await skuOf(ar2.id)).toBe('ITEM-2')
    const long = await save({ name_en: 'Samsung Galaxy S24 Ultra 512GB Titanium Black Edition' })
    const sku = await skuOf(long.id)
    expect(sku.length).toBeLessThanOrEqual(30)
    expect(sku.startsWith('SAMSUNG-GALAXY-S24-ULTRA')).toBe(true)
  })

  it('a typed SKU is kept, and editing with a blank SKU keeps the current one', async () => {
    const p = await save({ sku: 'MY-CODE', name_en: 'Own code' })
    expect(await skuOf(p.id)).toBe('MY-CODE')
    const v = (await db.query<{ version: number }>('select version from public.products where id = $1', [p.id])).rows[0]
    await save({ id: p.id, version: v.version, sku: '', name_en: 'Own code renamed' })
    expect(await skuOf(p.id)).toBe('MY-CODE')
  })

  it('variants without a SKU use the product code plus the variant name', async () => {
    const p = await save({
      name_en: 'T-shirt',
      has_variants: true,
      variants: [
        { name_en: 'Red L', selling_price: '3' },
        { sku: '', name_en: 'Blue M', selling_price: '3' },
      ],
    })
    const skus = (
      await db.query<{ sku: string }>('select sku from public.product_variants where product_id = $1 order by sku', [p.id])
    ).rows.map((r) => r.sku)
    expect(await skuOf(p.id)).toBe('T-SHIRT')
    expect(skus).toEqual(['T-SHIRT-BLUE-M', 'T-SHIRT-RED-L'])
  })

  it('import accepts rows without a SKU', async () => {
    const res = await as<{ created: number; errors: unknown[] }>(owner, 'import_products', {
      p: { business_id: biz, rows: [{ name_en: 'Screen guard' }, { sku: '', name_en: 'Screen guard' }] },
    })
    expect(res).toMatchObject({ created: 2, errors: [] })
    const skus = (
      await db.query<{ sku: string }>(
        `select sku from public.products where business_id = $1 and name_en = 'Screen guard' order by sku`,
        [biz],
      )
    ).rows.map((r) => r.sku)
    expect(skus).toEqual(['SCREEN-GUARD', 'SCREEN-GUARD-2'])
  })
})

describe('supplier invoice copies', () => {
  it('purchasing staff attach files under the purchase folder and can list them', async () => {
    const p = await draft()
    const a = await attach(owner, p)
    expect(a.path).toBe(path(p))
    await attach(stockist, p, { p_path: path(p, 'photo-1.jpg'), p_mime_type: 'image/jpeg' })
    const rows = await asUser(db, stockist, (tx) =>
      tx.query<{ file_name: string }>(
        'select file_name from public.purchase_attachments where purchase_id = $1 order by created_at',
        [p],
      ),
    )
    expect(rows.rows.map((r) => r.file_name)).toEqual(['Supplier invoice.pdf', 'Supplier invoice.pdf'])
  })

  it('cashiers and other businesses can neither add nor see them', async () => {
    const p = await draft()
    await attach(owner, p)
    await expect(attach(cashier, p)).rejects.toThrow(/app_error:forbidden/)
    await expect(attach(ownerB, p)).rejects.toThrow(/app_error:forbidden/)
    const seen = await asUser(db, cashier, (tx) =>
      tx.query('select 1 from public.purchase_attachments where purchase_id = $1', [p]),
    )
    expect(seen.rows).toHaveLength(0)
    const seenB = await asUser(db, ownerB, (tx) => tx.query('select 1 from public.purchase_attachments'))
    expect(seenB.rows).toHaveLength(0)
    expect(bizB).not.toBe(biz)
  })

  it('rejects paths outside the purchase folder, unknown types and large files', async () => {
    const p = await draft()
    const other = await draft()
    await expect(attach(owner, p, { p_path: path(other) })).rejects.toThrow(/invalid_attachment_path/)
    await expect(attach(owner, p, { p_path: `${biz}/branding/x.pdf` })).rejects.toThrow(/invalid_attachment_path/)
    await expect(attach(owner, p, { p_path: path(p, '../x.pdf') })).rejects.toThrow(/invalid_attachment_path/)
    await expect(attach(owner, p, { p_mime_type: 'text/html' })).rejects.toThrow(/invalid_attachment_type/)
    await expect(attach(owner, p, { p_size_bytes: 6_000_000 })).rejects.toThrow(/attachment_too_large/)
  })

  it('copies can be removed from a draft but are kept once the purchase is posted', async () => {
    const p = await draft()
    const a = await attach(owner, p, { p_path: path(p, 'wrong.pdf') })
    expect(await as<string>(owner, 'delete_purchase_attachment', { p_attachment: a.id })).toBe(path(p, 'wrong.pdf'))
    const keep = await attach(owner, p)
    await as(owner, 'post_purchase', { p_purchase: p })
    await expect(as(owner, 'delete_purchase_attachment', { p_attachment: keep.id })).rejects.toThrow(/purchase_not_draft/)
    // Proof can still be added after posting.
    await attach(owner, p, { p_path: path(p, 'later.pdf') })
    const audit = await db.query<{ action: string }>(
      `select action from audit.audit_logs where entity_id = $1 and action like 'purchase.attachment%'`,
      [p],
    )
    expect(audit.rows.map((r) => r.action)).toContain('purchase.attachment_deleted')
  })
})
