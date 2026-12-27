import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/**
 * Restaurant edition (migration 40): menu options priced on the server, kitchen stations, order details.
 */

let db: PGlite
let admin: string, owner: string, cashier: string, ownerB: string
let biz: string, bizB: string, branch: string, pcs: string
let burger: string, cola: string, size: string, extras: string, sizeIds: Record<string, string>, extraIds: Record<string, string>

const uuid = () => crypto.randomUUID()
const as = <T>(user: string, fn: string, args: Record<string, unknown> = {}) => asUser(db, user, (tx) => rpc<T>(tx, fn, args))

type SaleResult = { id: string; invoice_number: string; grand_total: string }
const cardSale = (user: string, lines: unknown[], amount: string, extra: Record<string, unknown> = {}) =>
  as<SaleResult>(user, 'create_sale', {
    p: {
      business_id: biz,
      branch_id: branch,
      idempotency_key: uuid(),
      lines,
      payments: [{ method: 'card', amount }],
      ...extra,
    },
  })

const options = async (group: string) =>
  Object.fromEntries(
    (
      await db.query<{ id: string; name_en: string }>(
        'select id, name_en from public.modifier_options where group_id = $1 and is_active',
        [group],
      )
    ).rows.map((r) => [r.name_en, r.id]),
  )

beforeAll(async () => {
  db = await createDb()
  admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  cashier = await createUser(db, { email: 'rest-cashier@example.test' })
  ownerB = await createUser(db)
  biz = await registerApprovedBusiness(db, owner, admin)
  bizB = await registerApprovedBusiness(db, ownerB, admin)
  await as(admin, 'admin_set_edition', { p_business: biz, p_edition: 'restaurant' })
  const token = await as<string>(owner, 'create_invitation', {
    p_business: biz,
    p_email: 'rest-cashier@example.test',
    p_role_code: 'cashier',
  })
  await as(cashier, 'accept_invitation', { p_token: token })
  branch = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [biz])).rows[0].id
  pcs = (await db.query<{ id: string }>(`select id from public.units where code = 'pcs' and business_id is null`)).rows[0].id

  const product = async (sku: string, price: string) =>
    (
      await as<{ id: string }>(owner, 'save_product', {
        p: { business_id: biz, sku, name_en: sku, name_ar: `ع ${sku}`, unit_id: pcs, selling_price: price, track_stock: false },
      })
    ).id
  burger = await product('Burger', '1.500')
  cola = await product('Cola', '0.300')

  size = await as<string>(owner, 'save_modifier_group', {
    p: {
      business_id: biz,
      name_en: 'Size',
      min_select: 1,
      max_select: 1,
      options: [
        { name_en: 'Regular', price_delta: '0' },
        { name_en: 'Large', name_ar: 'كبير', price_delta: '0.500' },
      ],
    },
  })
  extras = await as<string>(owner, 'save_modifier_group', {
    p: {
      business_id: biz,
      name_en: 'Extras',
      min_select: 0,
      max_select: 2,
      sort_order: 1,
      options: [
        { name_en: 'Cheese', price_delta: '0.200' },
        { name_en: 'Egg', price_delta: '0.250' },
        { name_en: 'Jalapeño', price_delta: '0.100' },
      ],
    },
  })
  sizeIds = await options(size)
  extraIds = await options(extras)
  await as(owner, 'set_product_modifier_groups', { p_business: biz, p_product: burger, p_groups: [size, extras] })
})

describe('menu options', () => {
  it('the edition is Restaurant', async () => {
    const r = await db.query<{ edition: string }>('select edition from public.businesses where id = $1', [biz])
    expect(r.rows[0].edition).toBe('restaurant')
    await expect(as(admin, 'admin_set_edition', { p_business: biz, p_edition: 'cafe' })).rejects.toThrow(/invalid_edition/)
  })

  it('options are priced on the server and named on the line', async () => {
    const s = await cardSale(
      cashier,
      [
        { product_id: burger, quantity: '2', modifiers: [sizeIds.Large, extraIds.Cheese], note: 'no onion' },
        { product_id: cola, quantity: '1' },
      ],
      '4.700',
      { order_type: 'car', order_number: '17', order_ref: 'White Land Cruiser 1234' },
    )
    expect(s.grand_total).toBe('4.700') // 2 × (1.500 + 0.500 + 0.200) + 0.300
    const items = await db.query<{ name_en: string; name_ar: string; unit_price: string; modifiers: unknown; note: string }>(
      'select name_en, name_ar, unit_price::text, modifiers, note from public.sale_items where sale_id = $1 order by line_no',
      [s.id],
    )
    expect(items.rows[0]).toMatchObject({
      name_en: 'Burger (Large, Cheese)',
      name_ar: 'ع Burger (كبير، Cheese)',
      unit_price: '2.200',
      note: 'no onion',
    })
    expect(items.rows[0].modifiers).toEqual([
      { id: sizeIds.Large, name_en: 'Large', name_ar: 'كبير', price: 0.5 },
      { id: extraIds.Cheese, name_en: 'Cheese', name_ar: null, price: 0.2 },
    ])
    expect(items.rows[1]).toMatchObject({ name_en: 'Cola', modifiers: null, note: null })
    const sale = await db.query('select order_type, order_number, order_ref from public.sales where id = $1', [s.id])
    expect(sale.rows[0]).toEqual({ order_type: 'car', order_number: '17', order_ref: 'White Land Cruiser 1234' })
  })

  it('a required choice is enforced, and so is the maximum', async () => {
    await expect(cardSale(cashier, [{ product_id: burger, quantity: '1' }], '1.500')).rejects.toThrow(/modifiers_out_of_range/)
    await expect(
      cardSale(
        cashier,
        [
          {
            product_id: burger,
            quantity: '1',
            modifiers: [sizeIds.Regular, extraIds.Cheese, extraIds.Egg, extraIds['Jalapeño']],
          },
        ],
        '2.050',
      ),
    ).rejects.toThrow(/modifiers_out_of_range/)
    await expect(
      cardSale(cashier, [{ product_id: burger, quantity: '1', modifiers: [sizeIds.Regular, sizeIds.Large] }], '2.000'),
    ).rejects.toThrow(/modifiers_out_of_range/)
  })

  it('options of another product or business are refused; a client price below the options needs discount rights', async () => {
    await expect(cardSale(cashier, [{ product_id: cola, quantity: '1', modifiers: [extraIds.Cheese] }], '0.500')).rejects.toThrow(
      /invalid_modifiers/,
    )
    await expect(
      cardSale(cashier, [{ product_id: burger, quantity: '1', modifiers: [sizeIds.Large], unit_price: '1.500' }], '1.500'),
    ).rejects.toThrow(/discount_not_allowed/)
    await expect(
      as(ownerB, 'set_product_modifier_groups', { p_business: bizB, p_product: burger, p_groups: [size] }),
    ).rejects.toThrow(/not_found/)
    await expect(
      as(cashier, 'save_modifier_group', { p: { business_id: biz, name_en: 'X', options: [{ name_en: 'Y' }] } }),
    ).rejects.toThrow(/forbidden/)
  })

  it('editing a group deactivates options left out; old sales keep their names', async () => {
    await as(owner, 'save_modifier_group', {
      p: {
        id: extras,
        business_id: biz,
        name_en: 'Extras',
        min_select: 0,
        max_select: 2,
        options: [
          { id: extraIds.Cheese, name_en: 'Cheddar', price_delta: '0.300' },
          { id: extraIds.Egg, name_en: 'Egg', price_delta: '0.250' },
        ],
      },
    })
    expect(Object.keys(await options(extras)).sort()).toEqual(['Cheddar', 'Egg'])
    await expect(
      cardSale(cashier, [{ product_id: burger, quantity: '1', modifiers: [sizeIds.Regular, extraIds['Jalapeño']] }], '1.600'),
    ).rejects.toThrow(/invalid_modifiers/)
    const s = await cardSale(
      cashier,
      [{ product_id: burger, quantity: '1', modifiers: [sizeIds.Regular, extraIds.Cheese] }],
      '1.800',
    )
    expect(s.grand_total).toBe('1.800')
    const old = await db.query<{ n: number }>(
      `select count(*)::int as n from public.sale_items where name_en = 'Burger (Large, Cheese)'`,
    )
    expect(old.rows[0].n).toBe(1)
  })

  it('order details are checked', async () => {
    await expect(cardSale(cashier, [{ product_id: cola, quantity: '1' }], '0.300', { order_type: 'delivery' })).rejects.toThrow(
      /invalid_order_details/,
    )
    await expect(cardSale(cashier, [{ product_id: cola, quantity: '1', note: 'x'.repeat(141) }], '0.300')).rejects.toThrow(
      /invalid_note/,
    )
  })
})

describe('kitchen stations', () => {
  it('a station takes categories and a printer per branch; members can read it', async () => {
    const grill = (
      await asUser(db, owner, (tx) =>
        tx.query<{ id: string }>(`insert into public.categories (business_id, name_en) values ($1, 'Burgers') returning id`, [
          biz,
        ]),
      )
    ).rows[0].id
    const station = await as<string>(owner, 'save_kitchen_station', {
      p: {
        business_id: biz,
        branch_id: branch,
        name: 'Grill',
        category_ids: [grill],
        printer: { host: '192.168.1.50', port: 9100, paper_width: 80, copies: 1 },
      },
    })
    const cat = await db.query('select kitchen_station_id from public.categories where id = $1', [grill])
    expect(cat.rows[0]).toEqual({ kitchen_station_id: station })
    const seen = await asUser(db, cashier, (tx) =>
      tx.query('select host, port, paper_width from public.kitchen_printers where station_id = $1', [station]),
    )
    expect(seen.rows).toEqual([{ host: '192.168.1.50', port: 9100, paper_width: 80 }])
    const other = await asUser(db, ownerB, (tx) =>
      tx.query('select * from public.kitchen_stations where business_id = $1', [biz]),
    )
    expect(other.rows).toEqual([])

    await expect(
      as(owner, 'save_kitchen_station', {
        p: { business_id: biz, branch_id: branch, name: 'Bad', printer: { host: 'http://x/;rm' } },
      }),
    ).rejects.toThrow(/invalid_printer/)
    await expect(as(owner, 'save_kitchen_station', { p: { business_id: biz, name: 'grill' } })).rejects.toThrow(
      /station_name_taken/,
    )
    await expect(as(cashier, 'save_kitchen_station', { p: { business_id: biz, name: 'Drinks' } })).rejects.toThrow(/forbidden/)

    // Deactivating frees its categories; printer removed with null.
    await as(owner, 'save_kitchen_station', {
      p: { id: station, business_id: biz, branch_id: branch, name: 'Grill', is_active: false, printer: null },
    })
    const after = await db.query('select kitchen_station_id from public.categories where id = $1', [grill])
    expect(after.rows[0]).toEqual({ kitchen_station_id: null })
    const printers = await db.query('select * from public.kitchen_printers where station_id = $1', [station])
    expect(printers.rows).toEqual([])
  })
})
