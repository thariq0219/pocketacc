import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/** One-off proforma lines and sales screen buttons (migration 31). */
let db: PGlite
let owner: string, cashier: string, biz: string, branch: string, cable: string

const as = <T>(user: string, fn: string, args: Record<string, unknown> = {}) => asUser(db, user, (tx) => rpc<T>(tx, fn, args))
const proforma = (lines: unknown[], user = owner) =>
  as<{ id: string; number: string; version: number }>(user, 'save_proforma', {
    p: { business_id: biz, branch_id: branch, lines },
  })
const items = async (id: string) =>
  (
    await db.query<{
      product_id: string | null
      custom: boolean
      name_en: string
      sku: string | null
      line_total: string
      line_vat: string
    }>(
      'select product_id, custom, name_en, sku, line_total::text, line_vat::text from public.proforma_items where proforma_id = $1 order by line_no',
      [id],
    )
  ).rows

beforeAll(async () => {
  db = await createDb()
  const admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  biz = await registerApprovedBusiness(db, owner, admin)
  await db.query('update public.subscriptions set max_users = 20 where business_id = $1', [biz])
  await db.query("update public.businesses set vat_registered = true, vat_number = 'OM1234567890' where id = $1", [biz])
  cashier = await createUser(db, { email: 'cashier-pf@example.test' })
  const token = await as<string>(owner, 'create_invitation', {
    p_business: biz,
    p_email: 'cashier-pf@example.test',
    p_role_code: 'cashier',
  })
  await as(cashier, 'accept_invitation', { p_token: token })
  branch = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [biz])).rows[0].id
  const pcs = (await db.query<{ id: string }>(`select id from public.units where code = 'pcs' and business_id is null`)).rows[0]
    .id
  cable = (
    await as<{ id: string }>(owner, 'save_product', {
      p: { business_id: biz, sku: 'CBL', name_en: 'Cable', unit_id: pcs, selling_price: '2.100', track_stock: false },
    })
  ).id
})

describe('one-off proforma lines', () => {
  it('mixes catalog items and typed lines, in order, with VAT', async () => {
    const pf = await proforma([
      { product_id: cable, quantity: '1' },
      { custom: true, name_en: '  Installation on site ', quantity: '2', unit_price: '10.500' },
    ])
    const rows = await items(pf.id)
    expect(rows).toEqual([
      { product_id: cable, custom: false, name_en: 'Cable', sku: 'CBL', line_total: '2.100', line_vat: '0.100' },
      { product_id: null, custom: true, name_en: 'Installation on site', sku: null, line_total: '21.000', line_vat: '1.000' },
    ])
    const h = await db.query<{ grand_total: string }>('select grand_total::text from public.proformas where id = $1', [pf.id])
    expect(h.rows[0].grand_total).toBe('23.100')
  })

  it('any price may be typed; a discount still needs permission; input is checked', async () => {
    const pf = await proforma([{ custom: true, name_en: 'Design work', quantity: '1', unit_price: '50' }], cashier)
    expect((await items(pf.id))[0].line_total).toBe('50.000')
    await expect(
      proforma([{ custom: true, name_en: 'Design', quantity: '1', unit_price: '50', discount: '5' }], cashier),
    ).rejects.toThrow(/discount_not_allowed/)
    await expect(proforma([{ custom: true, name_en: ' ', quantity: '1', unit_price: '5' }])).rejects.toThrow(
      /custom_line_name_required/,
    )
    await expect(proforma([{ custom: true, name_en: 'X', quantity: '0', unit_price: '5' }])).rejects.toThrow(/invalid_quantity/)
    await expect(proforma([{ custom: true, name_en: 'X', quantity: '1', unit_price: '1.0001' }])).rejects.toThrow(/invalid_price/)
    await expect(proforma([{ custom: true, name_en: 'X', quantity: '1', unit_price: '1', tax_code: 'NOPE' }])).rejects.toThrow(
      /invalid_tax_code/,
    )
    await expect(proforma([])).rejects.toThrow(/lines_required/)
  })

  it('a one-off line cannot be sold as it is', async () => {
    await expect(
      as(owner, 'create_sale', {
        p: {
          business_id: biz,
          branch_id: branch,
          idempotency_key: crypto.randomUUID(),
          lines: [{ custom: true, name_en: 'Installation', quantity: '1', unit_price: '5' }],
          payments: [{ method: 'cash', amount: '5.000' }],
        },
      }),
    ).rejects.toThrow()
  })
})

describe('sales screen buttons', () => {
  it('owner saves up to 24 buttons; bad lists and cashiers are refused', async () => {
    const list = [
      { sku: 'CBL', label: 'Cable' },
      { sku: 'WATER-500', label: 'Water' },
    ]
    const s = await as<Record<string, unknown>>(owner, 'update_business_settings', {
      p_business: biz,
      p_settings: { pos_favourites: list },
    })
    expect(s.pos_favourites).toEqual(list)
    for (const bad of [
      'CBL',
      [{ sku: 'CBL' }],
      [{ sku: '', label: 'x' }],
      [{ sku: 'CBL', label: 'A label that is far too long for a button' }],
      [{ sku: 'CBL', label: 'x', extra: 1 }],
      Array.from({ length: 25 }, (_, i) => ({ sku: `S${i}`, label: `B${i}` })),
    ]) {
      await expect(
        as(owner, 'update_business_settings', { p_business: biz, p_settings: { pos_favourites: bad } }),
      ).rejects.toThrow(/invalid_setting/)
    }
    await expect(
      as(cashier, 'update_business_settings', { p_business: biz, p_settings: { pos_favourites: [] } }),
    ).rejects.toThrow(/forbidden/)
  })
})
