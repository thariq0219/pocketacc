import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/**
 * Phase 4d: invoice QR codes (public, read-only view of one document by unguessable token).
 */

type PublicDoc = {
  business: { name_en: string; vat_number: string | null; settings: Record<string, unknown> }
  branch: { name_en: string }
  header: { invoice_number: string; status: string; grand_total: string; customer_snapshot: Record<string, string> | null }
  items: Record<string, unknown>[]
  payments: Record<string, unknown>[]
  original: { invoice_number: string } | null
  credit_note: { invoice_number: string } | null
}

let db: PGlite
let owner: string, biz: string, branch: string
let saleId: string, token: string

const uuid = () => crypto.randomUUID()
const as = <T>(user: string, fn: string, args: Record<string, unknown> = {}) => asUser(db, user, (tx) => rpc<T>(tx, fn, args))
const anon = <T>(p_token: unknown) => asUser(db, null, (tx) => rpc<T>(tx, 'public_document', { p_token }))

beforeAll(async () => {
  db = await createDb()
  const admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  biz = await registerApprovedBusiness(db, owner, admin)
  branch = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [biz])).rows[0].id
  const pcs = (await db.query<{ id: string }>(`select id from public.units where code = 'pcs' and business_id is null`)).rows[0]
    .id
  await as(owner, 'update_business_settings', { p_business: biz, p_settings: { require_cash_session: false } })
  const product = await as<{ id: string }>(owner, 'save_product', {
    p: { business_id: biz, sku: 'QR-1', name_en: 'Cable', unit_id: pcs, selling_price: '2.000', track_stock: false },
  })
  const customer = await as<string>(owner, 'save_customer', {
    p: { business_id: biz, name: 'Muna Al-Rawahi', mobile: '+96899887766', email: 'muna@example.test' },
  })
  const r = await as<{ id: string }>(owner, 'create_sale', {
    p: {
      business_id: biz,
      branch_id: branch,
      idempotency_key: uuid(),
      customer_id: customer,
      lines: [{ product_id: product.id, quantity: '1' }],
      payments: [{ method: 'card', amount: '2.000', reference: 'AUTH-9921' }],
    },
  })
  saleId = r.id
  token = (await db.query<{ public_token: string }>('select public_token from public.sales where id = $1', [saleId])).rows[0]
    .public_token
})

describe('public invoice view', () => {
  it('gives every sale its own 32-character token', async () => {
    expect(token).toMatch(/^[0-9a-f]{32}$/)
    const seen = await asUser(
      db,
      owner,
      async (tx) =>
        (await tx.query<{ public_token: string }>('select public_token from public.sales where id = $1', [saleId])).rows[0],
    )
    expect(seen.public_token).toBe(token)
  })

  it('shows the document to anyone with the token, without private details', async () => {
    const d = await anon<PublicDoc>(token)
    expect(d.header).toMatchObject({ status: 'finalized', grand_total: '2.000' })
    expect(d.header.customer_snapshot).toEqual({ name: 'Muna Al-Rawahi', vat_number: null, mobile: '•••••••••766' })
    expect(d.items).toHaveLength(1)
    expect(d.items[0]).not.toHaveProperty('unit_cost_snapshot')
    expect(d.payments[0]).toEqual({ method: 'card', amount: '2.000', tendered: null, change_given: '0.000' })
    expect(JSON.stringify(d)).not.toContain('AUTH-9921')
    expect(JSON.stringify(d)).not.toContain('muna@example.test')
    expect(d.branch.name_en).toBeTruthy()
  })

  it('shows a voided invoice as voided, with its credit note', async () => {
    await as(owner, 'void_sale', { p: { sale_id: saleId, reason: 'Returned', idempotency_key: uuid() } })
    const d = await anon<PublicDoc>(token)
    expect(d.header.status).toBe('voided')
    expect(d.credit_note?.invoice_number).toMatch(/^CN-/)
    const cnToken = (
      await db.query<{ public_token: string }>(`select public_token from public.sales where original_sale_id = $1`, [saleId])
    ).rows[0].public_token
    expect((await anon<PublicDoc>(cnToken)).original?.invoice_number).toBeTruthy()
  })

  it('returns nothing for unknown or malformed tokens', async () => {
    expect(await anon('0'.repeat(32))).toBeNull()
    expect(await anon("' or 1=1 --")).toBeNull()
    expect(await anon(null)).toBeNull()
  })

  it('stops working when the business switches QR codes off', async () => {
    await expect(as(owner, 'update_business_settings', { p_business: biz, p_settings: { invoice_qr: 'no' } })).rejects.toThrow(
      /invalid_setting/,
    )
    await as(owner, 'update_business_settings', { p_business: biz, p_settings: { invoice_qr: false } })
    expect(await anon(token)).toBeNull()
    await as(owner, 'update_business_settings', { p_business: biz, p_settings: { invoice_qr: true } })
    expect(await anon(token)).not.toBeNull()
  })

  it('anonymous visitors still cannot read the sales table', async () => {
    await expect(asUser(db, null, (tx) => tx.query('select * from public.sales'))).rejects.toThrow(/permission denied/)
  })
})

describe('Arabic on documents (migration 29)', () => {
  it('is off unless the owner turns it on, and the public copy follows the setting', async () => {
    expect((await anon<PublicDoc>(token)).business.settings).not.toHaveProperty('documents_arabic')
    const s = await as<Record<string, unknown>>(owner, 'update_business_settings', {
      p_business: biz,
      p_settings: { documents_arabic: true },
    })
    expect(s.documents_arabic).toBe(true)
    expect((await anon<PublicDoc>(token)).business.settings.documents_arabic).toBe(true)
    await expect(
      as(owner, 'update_business_settings', { p_business: biz, p_settings: { documents_arabic: 'yes' } }),
    ).rejects.toThrow(/invalid_setting/)
  })
})
