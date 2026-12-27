import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/**
 * Phase 8 offline stress: two tills sell the same item for a long offline stretch (more sales than
 * there is stock), then come back online together. Their queues are sent interleaved, with part of
 * each batch sent twice (a dropped connection mid-sync). Every sale must land exactly once, with the
 * number the device printed, the stock ledger must move once per sale (negative stock recorded as a
 * discrepancy, never refused), and the reports must add up.
 */
const PER_DEVICE = 150
const RESENT = 30 // per device: sent again as if the first reply was lost

let db: PGlite
let owner: string, biz: string, branch: string, item: string
const uuid = () => crypto.randomUUID()
const as = <T>(user: string, fn: string, args: Record<string, unknown> = {}) => asUser(db, user, (tx) => rpc<T>(tx, fn, args))

interface Queued {
  p: Record<string, unknown>
}

beforeAll(async () => {
  db = await createDb()
  const admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  biz = await registerApprovedBusiness(db, owner, admin)
  branch = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [biz])).rows[0].id
  const pcs = (await db.query<{ id: string }>(`select id from public.units where code = 'pcs' and business_id is null`)).rows[0]
    .id
  item = (
    await as<{ id: string }>(owner, 'save_product', {
      p: { business_id: biz, sku: 'WTR', name_en: 'Water 500ml', unit_id: pcs, selling_price: '0.200', tax_code: 'ZERO' },
    })
  ).id
})

/** A device's offline queue: one sale per reserved number, oldest first, as the till saves them. */
async function offlineQueue(label: string, startedHoursAgo: number): Promise<Queued[]> {
  const d = await as<{ id: string }>(owner, 'register_device', { p_business: biz, p_branch: branch, p_label: label })
  const pool = await as<{ numbers: string[] }>(owner, 'reserve_invoice_numbers', { p_device: d.id, p_count: PER_DEVICE })
  expect(pool.numbers).toHaveLength(PER_DEVICE)
  const start = Date.now() - startedHoursAgo * 3600_000
  return pool.numbers.map((number, i) => ({
    p: {
      id: uuid(),
      business_id: biz,
      branch_id: branch,
      idempotency_key: uuid(),
      offline: true,
      device_id: d.id,
      invoice_number: number,
      device_created_at: new Date(start + i * 60_000).toISOString(),
      lines: [{ product_id: item, quantity: '1', unit_price: '0.200' }],
      payments: [{ method: 'cash', amount: '0.200' }],
      expected_total: '0.200',
    },
  }))
}

describe('offline stress', () => {
  it(`two tills, ${PER_DEVICE} offline sales each, synced together with resends: every sale once, stock and reports exact`, async () => {
    const a = await offlineQueue('Counter A', 6)
    const b = await offlineQueue('Counter B', 5)

    // Back online together: the two queues arrive interleaved, and the first RESENT of each are sent again.
    const sends: Queued[] = []
    for (let i = 0; i < PER_DEVICE; i++) sends.push(a[i], b[i])
    sends.push(...a.slice(0, RESENT), ...b.slice(0, RESENT))

    const started = performance.now()
    let replayed = 0
    for (const s of sends) {
      const r = await as<{ invoice_number: string; replayed: boolean }>(owner, 'create_sale', s)
      expect(r.invoice_number).toBe(s.p.invoice_number)
      if (r.replayed) replayed++
    }
    const ms = performance.now() - started
    expect(replayed).toBe(2 * RESENT)

    // Every sale exactly once, with the number its device printed.
    const sales = await db.query<{ n: number; numbers: number; total: string }>(
      `select count(*)::int n, count(distinct invoice_number)::int numbers, sum(grand_total)::text total
         from public.sales where business_id = $1 and doc_type = 'invoice'`,
      [biz],
    )
    expect(sales.rows[0]).toEqual({ n: 2 * PER_DEVICE, numbers: 2 * PER_DEVICE, total: (2 * PER_DEVICE * 0.2).toFixed(3) })

    // Stock moved once per sale; selling past zero is recorded, never refused.
    const stock = await db.query<{ on_hand: string }>(
      'select on_hand::text from public.stock_balances where product_id = $1 and branch_id = $2',
      [item, branch],
    )
    expect(Number(stock.rows[0].on_hand)).toBe(-2 * PER_DEVICE)
    const moves = await db.query<{ n: number }>('select count(*)::int n from public.inventory_movements where product_id = $1', [
      item,
    ])
    expect(moves.rows[0].n).toBe(2 * PER_DEVICE)
    const open = await db.query<{ n: number }>(
      `select count(*)::int n from public.stock_discrepancies
        where product_id = $1 and kind = 'negative_stock' and resolved_at is null`,
      [item],
    )
    expect(open.rows[0].n).toBeGreaterThan(0)

    // The reports see the same money: payments by method equal the sales.
    const days = await as<{ rows: { method: string; net: string; count: number }[] }>(owner, 'business_report', {
      p_business: biz,
      p_kind: 'payments_by_method',
      p_from: (await db.query<{ d: string }>('select (app.business_today($1) - 2)::text d', [biz])).rows[0].d,
      p_to: (await db.query<{ d: string }>('select app.business_today($1)::text d', [biz])).rows[0].d,
    })
    const cash = days.rows.find((r) => r.method === 'cash')
    expect(cash).toMatchObject({ count: 2 * PER_DEVICE, net: (2 * PER_DEVICE * 0.2).toFixed(3) })

    // Recorded for the security review: sync throughput on the in-memory test database.
    console.info(`offline stress: ${sends.length} sends in ${Math.round(ms)} ms (${Math.round(ms / sends.length)} ms each)`)
  }, 300_000)
})
