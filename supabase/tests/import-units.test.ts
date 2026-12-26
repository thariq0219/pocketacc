import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/** Product import (migration 32): units by code or name, new units created, Excel-mangled barcodes. */
let db: PGlite
let owner: string, biz: string

type Result = { created: number; updated: number; errors: { row: number; error: string }[] }
const run = (rows: Record<string, string>[]) =>
  asUser(db, owner, (tx) => rpc<Result>(tx, 'import_products', { p: { business_id: biz, rows } }))
const unitOf = async (name: string) =>
  (
    await db.query<{ code: string; business_id: string | null }>(
      `select u.code, u.business_id from public.products p join public.units u on u.id = p.unit_id
        where p.business_id = $1 and p.name_en = $2`,
      [biz, name],
    )
  ).rows[0]

beforeAll(async () => {
  db = await createDb()
  const admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  biz = await registerApprovedBusiness(db, owner, admin)
})

describe('import units and barcodes', () => {
  it('finds units by code or name and creates the ones the business does not have', async () => {
    const r = await run([
      { sku: 'PA-00008', name_en: 'Blue Ballpoint Pen', unit: 'pcs', selling_price: '0.255' },
      { sku: 'PA-00015', name_en: 'Laundry Detergent 2kg', unit: 'bag', selling_price: '3.230' },
      { sku: 'PA-00016', name_en: 'Rice 5kg', unit: 'Bag', selling_price: '4.000' },
      { sku: 'PA-00017', name_en: 'Box of pens', unit: 'Box', selling_price: '2.000' },
      { sku: 'PA-00018', name_en: 'Jerry can', unit: 'Jerry Can', selling_price: '1.000' },
    ])
    expect(r).toMatchObject({ created: 5, errors: [] })
    expect(await unitOf('Blue Ballpoint Pen')).toEqual({ code: 'pcs', business_id: null })
    expect(await unitOf('Laundry Detergent 2kg')).toEqual({ code: 'bag', business_id: biz })
    expect((await unitOf('Rice 5kg')).code).toBe('bag')
    expect(await unitOf('Box of pens')).toEqual({ code: 'box', business_id: null })
    expect((await unitOf('Jerry can')).code).toBe('jerry_can')
    const bags = await db.query('select 1 from public.units where business_id = $1 and code = $2', [biz, 'bag'])
    expect(bags.rows).toHaveLength(1)
  })

  it('refuses a barcode that Excel turned into 6.29E+12, with its own error', async () => {
    const r = await run([{ sku: 'PA-00020', name_en: 'Stapler', barcode: '6.29E+12', selling_price: '1.000' }])
    expect(r).toMatchObject({ created: 0, errors: [{ row: 1, error: 'barcode_scientific' }] })
  })
})
