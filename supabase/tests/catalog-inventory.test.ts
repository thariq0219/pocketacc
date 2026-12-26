import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/**
 * Phase 3: catalog, inventory ledger and purchasing (spec §8, §11, §12, §30).
 */

type Saved = { id: string; version: number }
type Page<T> = { total: number; items: T[] }

let db: PGlite
let admin: string, owner: string, cashier: string, ownerB: string
let biz: string, bizB: string, branch: string, pcs: string
let supplier: string

const uuid = () => crypto.randomUUID()
const as = <T>(user: string, fn: string, args: Record<string, unknown> = {}) => asUser(db, user, (tx) => rpc<T>(tx, fn, args))

let skuCounter = 0
const newProduct = (overrides: Record<string, unknown> = {}) => {
  skuCounter += 1
  return as<Saved>(owner, 'save_product', {
    p: {
      business_id: biz,
      sku: `SKU-${skuCounter}`,
      name_en: `Product ${skuCounter}`,
      unit_id: pcs,
      selling_price: '5.000',
      purchase_price: '1.0000',
      min_stock: '2',
      ...overrides,
    },
  })
}

const balance = async (product: string) =>
  (
    await db.query<{ on_hand: string; avg_cost: string }>(
      'select on_hand::text, avg_cost::text from public.stock_balances where product_id = $1 and branch_id = $2',
      [product, branch],
    )
  ).rows[0]

const adjust = (lines: unknown[], reason = 'correction', key = uuid(), user = owner) =>
  as<string>(user, 'post_stock_adjustment', {
    p: { business_id: biz, branch_id: branch, reason_code: reason, idempotency_key: key, lines },
  })

const purchase = async (lines: unknown[], extra: Record<string, unknown> = {}) => {
  const id = await as<string>(owner, 'save_purchase', {
    p: { business_id: biz, branch_id: branch, supplier_id: supplier, lines, ...extra },
  })
  const number = await as<string>(owner, 'post_purchase', { p_purchase: id })
  return { id, number }
}

beforeAll(async () => {
  db = await createDb()
  admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  cashier = await createUser(db, { email: 'cashier3@example.test' })
  ownerB = await createUser(db)
  biz = await registerApprovedBusiness(db, owner, admin)
  bizB = await registerApprovedBusiness(db, ownerB, admin)
  await db.query('update public.subscriptions set max_users = 20 where business_id = $1', [biz])
  const token = await as<string>(owner, 'create_invitation', {
    p_business: biz,
    p_email: 'cashier3@example.test',
    p_role_code: 'cashier',
  })
  await as(cashier, 'accept_invitation', { p_token: token })

  branch = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [biz])).rows[0].id
  pcs = (await db.query<{ id: string }>(`select id from public.units where code = 'pcs' and business_id is null`)).rows[0].id
  supplier = await asUser(db, owner, async (tx) => {
    const r = await tx.query<{ id: string }>(
      `insert into public.suppliers (business_id, name, mobile) values ($1, 'Gulf Supplies', '+96891234567') returning id`,
      [biz],
    )
    return r.rows[0].id
  })
})

describe('products, SKUs and barcodes', () => {
  it('saves a product with barcodes and rejects duplicate SKUs case-insensitively', async () => {
    const p = await newProduct({ sku: 'IPH-15', barcodes: ['6291041500213'] })
    expect(p.version).toBe(1)
    await expect(newProduct({ sku: 'iph-15' })).rejects.toThrow(/duplicate_sku/)
  })

  it('rejects a barcode already used by another product', async () => {
    await newProduct({ barcodes: ['ABC-0001'] })
    await expect(newProduct({ barcodes: ['abc-0001'] })).rejects.toThrow(/duplicate_barcode/)
  })

  it('rejects an EAN-13 with a wrong check digit', async () => {
    await expect(newProduct({ barcodes: ['6291041500214'] })).rejects.toThrow(/invalid_barcode/)
  })

  it('a variant SKU cannot reuse a product SKU', async () => {
    await newProduct({ sku: 'CASE-1' })
    await expect(
      newProduct({
        has_variants: true,
        variants: [{ sku: 'CASE-1', name_en: 'Black' }],
      }),
    ).rejects.toThrow(/duplicate_sku/)
  })

  it('detects concurrent edits with the version number', async () => {
    const p = await newProduct()
    const base = { business_id: biz, id: p.id, sku: `EDIT-${p.id.slice(0, 4)}`, name_en: 'Edited', unit_id: pcs }
    const v2 = await as<Saved>(owner, 'save_product', { p: { ...base, version: 1 } })
    expect(v2.version).toBe(2)
    await expect(as(owner, 'save_product', { p: { ...base, version: 1 } })).rejects.toThrow(/stale_version/)
  })

  it('generates unique internal EAN-13 barcodes starting with 2', async () => {
    const a = await as<string>(owner, 'generate_barcode', { p_business: biz })
    const b = await as<string>(owner, 'generate_barcode', { p_business: biz })
    expect(a).toMatch(/^2\d{12}$/)
    expect(a).not.toBe(b)
    const digits = a.split('').map(Number)
    const sum = digits.slice(0, 12).reduce((s, d, i) => s + d * (i % 2 ? 3 : 1), 0)
    expect((10 - (sum % 10)) % 10).toBe(digits[12])
    await expect(as(cashier, 'generate_barcode', { p_business: biz })).rejects.toThrow(/forbidden/)
  })

  it('search finds by name, SKU and exact barcode, hiding costs from cashiers', async () => {
    await newProduct({ sku: 'GLX-S24', name_en: 'Galaxy S24', name_ar: 'جالكسي', barcodes: ['8806095300016'] })
    const byName = await as<Page<{ sku: string; purchase_price: string | null }>>(owner, 'search_products', {
      p_business: biz,
      p_query: 'galaxy',
    })
    expect(byName.items.map((i) => i.sku)).toEqual(['GLX-S24'])
    expect(byName.items[0].purchase_price).toBe('1.0000')

    const byArabic = await as<Page<{ sku: string }>>(owner, 'search_products', { p_business: biz, p_query: 'جالكسي' })
    expect(byArabic.total).toBe(1)

    const byBarcode = await as<Page<{ sku: string; purchase_price: string | null }>>(cashier, 'search_products', {
      p_business: biz,
      p_query: '8806095300016',
    })
    expect(byBarcode.items[0].sku).toBe('GLX-S24')
    expect(byBarcode.items[0].purchase_price).toBeNull()

    const hit = await as<{ product_id: string; kind: string }>(cashier, 'lookup_code', {
      p_business: biz,
      p_code: '8806095300016',
    })
    expect(hit.kind).toBe('barcode')
  })

  it('cost columns are not readable directly by API users', async () => {
    await expect(asUser(db, cashier, (tx) => tx.query('select purchase_price from public.products limit 1'))).rejects.toThrow(
      /permission denied/,
    )
    await expect(asUser(db, owner, (tx) => tx.query('select avg_cost from public.stock_balances limit 1'))).rejects.toThrow(
      /permission denied/,
    )
  })

  it('cashiers cannot create products or change prices', async () => {
    await expect(
      as(cashier, 'save_product', { p: { business_id: biz, sku: 'X-1', name_en: 'X', unit_id: pcs } }),
    ).rejects.toThrow(/forbidden/)
    await expect(
      as(cashier, 'bulk_update_prices', {
        p: { business_id: biz, field: 'selling_price', mode: 'percent', value: '10', category_id: uuid() },
      }),
    ).rejects.toThrow(/forbidden/)
  })

  it('bulk price update applies a percentage with 3-decimal half-up rounding and logs history', async () => {
    const p = await newProduct({ selling_price: '1.005' })
    const n = await as<number>(owner, 'bulk_update_prices', {
      p: { business_id: biz, field: 'selling_price', mode: 'percent', value: '10', product_ids: [p.id] },
    })
    expect(n).toBe(1)
    const row = (
      await db.query<{ selling_price: string }>('select selling_price::text from public.products where id = $1', [p.id])
    ).rows[0]
    expect(row.selling_price).toBe('1.106') // 1.1055 → 1.106
    const hist = await db.query('select 1 from public.product_price_history where product_id = $1', [p.id])
    expect(hist.rows).toHaveLength(1)
  })
})

describe('import', () => {
  it('creates rows, reports per-row errors and updates existing SKUs only when asked', async () => {
    const res = await as<{ created: number; updated: number; errors: { row: number; error: string }[] }>(
      owner,
      'import_products',
      {
        p: {
          business_id: biz,
          rows: [
            { sku: 'IMP-1', name_en: 'Imported 1', category: 'Chargers', brand: 'Anker', selling_price: '3.500' },
            { sku: 'IMP-2', name_en: 'Imported 2', unit: 'x'.repeat(41) },
            { sku: 'IMP-1', name_en: 'Duplicate in file' },
            { sku: '', name_en: 'No SKU' },
          ],
        },
      },
    )
    expect(res.created).toBe(2) // the row without a SKU gets one made from its name
    expect(res.errors.map((e) => [e.row, e.error])).toEqual([
      [2, 'invalid_unit'],
      [3, 'duplicate_sku'],
    ])
    expect((await db.query(`select 1 from public.products where sku = 'NO-SKU' and business_id = $1`, [biz])).rows).toHaveLength(
      1,
    )

    const upd = await as<{ created: number; updated: number }>(owner, 'import_products', {
      p: { business_id: biz, update_existing: true, rows: [{ sku: 'imp-1', name_en: 'Imported One', selling_price: '4' }] },
    })
    expect(upd).toMatchObject({ created: 0, updated: 1 })
    const row = (
      await db.query<{ name_en: string; selling_price: string; cat: string }>(
        `select p.name_en, p.selling_price::text, c.name_en cat from public.products p
         join public.categories c on c.id = p.category_id where p.sku = 'IMP-1'`,
      )
    ).rows[0]
    expect(row).toEqual({ name_en: 'Imported One', selling_price: '4.000', cat: 'Chargers' })
  })
})

describe('inventory ledger and adjustments', () => {
  it('opening stock is posted once; a retry with the same idempotency key changes nothing', async () => {
    const p = await newProduct()
    const key = uuid()
    const a1 = await adjust([{ product_id: p.id, quantity: '10', unit_cost: '2.0000' }], 'opening', key)
    const a2 = await adjust([{ product_id: p.id, quantity: '10', unit_cost: '2.0000' }], 'opening', key)
    expect(a2).toBe(a1)
    expect(await balance(p.id)).toEqual({ on_hand: '10.000', avg_cost: '2.0000' })
    await expect(adjust([{ product_id: p.id, quantity: '5' }], 'opening')).rejects.toThrow(/opening_exists/)
    const num = (await db.query<{ number: string }>('select number from public.stock_adjustments where id = $1', [a1])).rows[0]
    expect(num.number).toMatch(/^ADJ-\d{4}-\d{5}$/)
  })

  it('count mode posts the difference between counted and system quantity', async () => {
    const p = await newProduct()
    await adjust([{ product_id: p.id, quantity: '10' }], 'opening')
    await adjust([{ product_id: p.id, mode: 'count', counted_qty: '7' }], 'count')
    expect((await balance(p.id)).on_hand).toBe('7.000')
  })

  it('going negative opens a discrepancy that resolves when stock returns to zero or more', async () => {
    const p = await newProduct()
    await adjust([{ product_id: p.id, quantity: '2' }], 'opening')
    await adjust([{ product_id: p.id, quantity: '-5' }], 'lost')
    expect((await balance(p.id)).on_hand).toBe('-3.000')
    const open = await db.query('select 1 from public.stock_discrepancies where product_id = $1 and resolved_at is null', [p.id])
    expect(open.rows).toHaveLength(1)
    await adjust([{ product_id: p.id, quantity: '3' }], 'found')
    const still = await db.query('select 1 from public.stock_discrepancies where product_id = $1 and resolved_at is null', [p.id])
    expect(still.rows).toHaveLength(0)
  })

  it('damaged stock must reduce quantity', async () => {
    const p = await newProduct()
    await expect(adjust([{ product_id: p.id, quantity: '1' }], 'damaged')).rejects.toThrow(/invalid_quantity/)
  })

  it('the movement ledger is immutable, even for the database owner', async () => {
    const p = await newProduct()
    await adjust([{ product_id: p.id, quantity: '1' }], 'opening')
    await expect(db.query('update public.inventory_movements set quantity = 99 where product_id = $1', [p.id])).rejects.toThrow(
      /immutable|append-only/,
    )
    await expect(db.query('delete from public.inventory_movements where product_id = $1', [p.id])).rejects.toThrow(
      /immutable|append-only/,
    )
    await expect(
      asUser(db, owner, (tx) =>
        tx.query(
          `insert into public.inventory_movements (business_id, branch_id, product_id, movement_type, quantity, ref_table, ref_id)
           values ($1, $2, $3, 'adjustment_add', 100, 'x', $4)`,
          [biz, branch, p.id, uuid()],
        ),
      ),
    ).rejects.toThrow(/permission denied/)
  })

  it('cashiers cannot adjust stock', async () => {
    const p = await newProduct()
    await expect(adjust([{ product_id: p.id, quantity: '1' }], 'found', uuid(), cashier)).rejects.toThrow(/forbidden/)
  })

  it('stock balances always equal the sum of the ledger', async () => {
    await db.query('select app.rebuild_stock_balances($1)', [biz])
    const diff = await db.query(
      `select sb.product_id from public.stock_balances sb
       where sb.business_id = $1 and sb.on_hand <> coalesce((select sum(m.quantity) from public.inventory_movements m
         where m.business_id = sb.business_id and m.branch_id = sb.branch_id and m.product_id = sb.product_id
           and m.variant_key = sb.variant_key), 0)`,
      [biz],
    )
    expect(diff.rows).toHaveLength(0)
  })
})

describe('purchasing', () => {
  it('posting a purchase numbers it, computes VAT, adds stock and maintains moving-average cost', async () => {
    const p = await newProduct()
    const first = await purchase([{ product_id: p.id, quantity: '10', unit_cost: '1.0000' }], { supplier_invoice_no: 'INV-77' })
    expect(first.number).toMatch(/^PUR-\d{4}-\d{5}$/)
    const totals = (
      await db.query<{ subtotal: string; vat_total: string; grand_total: string }>(
        'select subtotal::text, vat_total::text, grand_total::text from public.purchases where id = $1',
        [first.id],
      )
    ).rows[0]
    expect(totals).toEqual({ subtotal: '10.000', vat_total: '0.500', grand_total: '10.500' })

    await purchase([{ product_id: p.id, quantity: '10', unit_cost: '2.0000' }])
    expect(await balance(p.id)).toEqual({ on_hand: '20.000', avg_cost: '1.5000' })

    // posting again is a no-op; a posted purchase cannot be edited
    expect(await as(owner, 'post_purchase', { p_purchase: first.id })).toBe(first.number)
    await expect(
      as(owner, 'save_purchase', {
        p: { business_id: biz, id: first.id, branch_id: branch, supplier_id: supplier, lines: [] },
      }),
    ).rejects.toThrow(/stale_or_not_draft/)
    await expect(db.query('delete from public.purchase_items where purchase_id = $1', [first.id])).rejects.toThrow(
      /immutable_record/,
    )
    // the same supplier invoice number cannot be entered twice
    await expect(
      purchase([{ product_id: p.id, quantity: '1', unit_cost: '1' }], { supplier_invoice_no: 'inv-77' }),
    ).rejects.toThrow(/duplicate_supplier_invoice/)
  })

  it('receives a purchase order partially, then fully, and blocks over-receipt', async () => {
    const p = await newProduct()
    const po = await as<string>(owner, 'save_purchase_order', {
      p: {
        business_id: biz,
        branch_id: branch,
        supplier_id: supplier,
        lines: [{ product_id: p.id, quantity: '10', unit_cost: '3' }],
      },
    })
    await as(owner, 'set_purchase_order_status', { p_po: po, p_status: 'ordered' })
    const poItem = (await db.query<{ id: string }>('select id from public.purchase_order_items where po_id = $1', [po])).rows[0]
      .id

    // receive 4 of 10
    const draft = await as<string>(owner, 'receive_purchase_order', { p_po: po })
    await as(owner, 'save_purchase', {
      p: {
        business_id: biz,
        id: draft,
        branch_id: branch,
        supplier_id: supplier,
        po_id: po,
        lines: [{ po_item_id: poItem, product_id: p.id, quantity: '4', unit_cost: '3' }],
      },
    })
    await as(owner, 'post_purchase', { p_purchase: draft })
    let status = (
      await db.query<{ status: string; number: string }>('select status, number from public.purchase_orders where id = $1', [po])
    ).rows[0]
    expect(status.status).toBe('partially_received')
    expect(status.number).toMatch(/^PO-/)

    // the next receipt proposes the remaining 6
    const draft2 = await as<string>(owner, 'receive_purchase_order', { p_po: po })
    const q = (
      await db.query<{ quantity: string }>('select quantity::text from public.purchase_items where purchase_id = $1', [draft2])
    ).rows[0]
    expect(q.quantity).toBe('6.000')

    // over-receipt (7 > 6 outstanding) is rejected
    const over = await as<string>(owner, 'save_purchase', {
      p: {
        business_id: biz,
        branch_id: branch,
        supplier_id: supplier,
        po_id: po,
        lines: [{ po_item_id: poItem, product_id: p.id, quantity: '7', unit_cost: '3' }],
      },
    })
    await expect(as(owner, 'post_purchase', { p_purchase: over })).rejects.toThrow(/over_receipt/)

    await as(owner, 'post_purchase', { p_purchase: draft2 })
    status = (
      await db.query<{ status: string; number: string }>('select status, number from public.purchase_orders where id = $1', [po])
    ).rows[0]
    expect(status.status).toBe('received')
    expect((await balance(p.id)).on_hand).toBe('10.000')
  })

  it('purchase returns reduce stock, cannot exceed what was received, and feed the supplier balance', async () => {
    const p = await newProduct()
    const { id } = await purchase([{ product_id: p.id, quantity: '5', unit_cost: '2' }]) // 10.000 + 0.500 VAT
    const item = (await db.query<{ id: string }>('select id from public.purchase_items where purchase_id = $1', [id])).rows[0].id
    const ret = (qty: string, key = uuid()) =>
      as<string>(owner, 'post_purchase_return', {
        p: {
          business_id: biz,
          branch_id: branch,
          supplier_id: supplier,
          purchase_id: id,
          idempotency_key: key,
          lines: [{ purchase_item_id: item, quantity: qty }],
        },
      })
    const key = uuid()
    const r1 = await ret('2', key)
    expect(await ret('2', key)).toBe(r1) // idempotent retry
    await expect(ret('4')).rejects.toThrow(/over_return/)
    expect((await balance(p.id)).on_hand).toBe('3.000')
    const rn = (
      await db.query<{ number: string; grand_total: string }>(
        'select number, grand_total::text from public.purchase_returns where id = $1',
        [r1],
      )
    ).rows[0]
    expect(rn).toEqual({ number: expect.stringMatching(/^PR-/), grand_total: '4.200' })
    await expect(db.query('update public.purchase_returns set grand_total = 0 where id = $1', [r1])).rejects.toThrow(/immutable/)

    await as(owner, 'record_supplier_payment', {
      p: { business_id: biz, supplier_id: supplier, amount: '1.300', method: 'cash', idempotency_key: uuid() },
    })
    const bal = await as<{ supplier_id: string; balance: string; returned: string }[]>(owner, 'supplier_balances', {
      p_business: biz,
    })
    // just check the identity purchased − returned − paid = balance
    const s = (
      await asUser(db, owner, (tx) =>
        tx.query<{ purchased: string; returned: string; paid: string; balance: string }>(
          'select * from public.supplier_balances($1) where supplier_id = $2',
          [biz, supplier],
        ),
      )
    ).rows[0]
    expect(Number(s.purchased) - Number(s.returned) - Number(s.paid)).toBeCloseTo(Number(s.balance), 3)
    expect(bal).toBeDefined()
  })
})

describe('reports', () => {
  it('stock report filters low and negative items; valuation and movement history need report.inventory', async () => {
    const low = await newProduct({ min_stock: '5' })
    await adjust([{ product_id: low.id, quantity: '3', unit_cost: '2' }], 'opening')
    const neg = await newProduct()
    await adjust([{ product_id: neg.id, quantity: '-1' }], 'lost')

    const lowRep = await as<Page<{ product_id: string; value: string | null }>>(owner, 'stock_report', {
      p_business: biz,
      p_filter: 'low',
    })
    expect(lowRep.items.map((i) => i.product_id)).toContain(low.id)
    expect(lowRep.items.find((i) => i.product_id === low.id)?.value).toBe('6.000')
    const negRep = await as<Page<{ product_id: string }>>(owner, 'stock_report', { p_business: biz, p_filter: 'negative' })
    expect(negRep.items.map((i) => i.product_id)).toContain(neg.id)

    const cashierRep = await as<Page<{ value: string | null }>>(cashier, 'stock_report', { p_business: biz })
    expect(cashierRep.items.every((i) => i.value === null)).toBe(true)
    await expect(as(cashier, 'stock_valuation', { p_business: biz })).rejects.toThrow(/forbidden/)
    await expect(as(cashier, 'item_movements', { p_product: low.id })).rejects.toThrow(/forbidden/)

    const val = await as<{ negative_count: number; total_value: string }>(owner, 'stock_valuation', { p_business: biz })
    expect(val.negative_count).toBeGreaterThanOrEqual(1)
    expect(Number(val.total_value)).toBeGreaterThan(0)

    const mv = await as<Page<{ type: string; balance_after: string; ref_number: string }>>(owner, 'item_movements', {
      p_product: neg.id,
    })
    expect(mv.items[0]).toMatchObject({ type: 'adjustment_remove', balance_after: '-1.000' })
    expect(mv.items[0].ref_number).toMatch(/^ADJ-/)
  })
})

describe('tenant isolation (phase 3)', () => {
  it("another business's owner cannot read or touch this catalog, stock or purchasing data", async () => {
    const p = await newProduct()
    await expect(as(ownerB, 'search_products', { p_business: biz })).rejects.toThrow(/forbidden/)
    await expect(as(ownerB, 'get_product', { p_product: p.id })).rejects.toThrow(/product_not_found/)
    await expect(as(ownerB, 'stock_report', { p_business: biz })).rejects.toThrow(/forbidden/)
    await expect(as(ownerB, 'item_movements', { p_product: p.id })).rejects.toThrow(/forbidden/)
    await expect(
      as(ownerB, 'post_stock_adjustment', {
        p: {
          business_id: biz,
          branch_id: branch,
          reason_code: 'found',
          idempotency_key: uuid(),
          lines: [{ product_id: p.id, quantity: '1' }],
        },
      }),
    ).rejects.toThrow(/forbidden/)
    // using B's own business id with A's product or branch must also fail
    const branchB = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [bizB])).rows[0].id
    await expect(
      as(ownerB, 'post_stock_adjustment', {
        p: {
          business_id: bizB,
          branch_id: branchB,
          reason_code: 'found',
          idempotency_key: uuid(),
          lines: [{ product_id: p.id, quantity: '1' }],
        },
      }),
    ).rejects.toThrow(/product_not_found/)
    await expect(
      as(ownerB, 'save_purchase', {
        p: { business_id: bizB, branch_id: branchB, supplier_id: supplier, lines: [] },
      }),
    ).rejects.toThrow(/invalid_reference/)

    for (const table of [
      'products',
      'product_variants',
      'product_codes',
      'categories',
      'brands',
      'stock_balances',
      'inventory_movements',
      'stock_adjustments',
      'suppliers',
      'purchases',
      'purchase_items',
      'purchase_returns',
      'supplier_payments',
      'product_price_history',
      'stock_discrepancies',
    ]) {
      const rows = await asUser(db, ownerB, (tx) => tx.query(`select 1 from public.${table} where business_id = $1`, [biz]))
      expect(rows.rows, table).toHaveLength(0)
    }
  })

  it('RLS is enabled on every new public table', async () => {
    const r = await db.query<{ relname: string }>(
      `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`,
    )
    expect(r.rows).toEqual([])
  })
})
