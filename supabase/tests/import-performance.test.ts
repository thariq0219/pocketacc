import { describe, expect, it } from 'vitest'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/**
 * Phase 3 exit criterion: a 10,000-product import completes within target (docs/TESTING.md).
 * Opt-in (slow): PERF=1 npx vitest run supabase/tests/import-performance.test.ts
 * PGlite (WASM, single thread) is much slower than hosted Postgres, so passing here is conservative.
 */
describe.skipIf(!process.env.PERF)('import performance', () => {
  it('imports 10,000 products in batches of 500 and searches them quickly', { timeout: 600_000 }, async () => {
    const db = await createDb()
    const admin = await createUser(db, { admin: true })
    const owner = await createUser(db)
    const biz = await registerApprovedBusiness(db, owner, admin)

    const total = 10_000
    const started = performance.now()
    for (let b = 0; b < total / 500; b++) {
      const rows = Array.from({ length: 500 }, (_, i) => {
        const n = b * 500 + i
        return {
          sku: `P-${n}`,
          name_en: `Product ${n} ${['cable', 'charger', 'case', 'screen'][n % 4]}`,
          category: `Cat ${n % 20}`,
          brand: `Brand ${n % 50}`,
          barcode: `9${String(n).padStart(11, '0')}`,
          selling_price: '1.500',
          purchase_price: '0.900',
        }
      })
      const r = await asUser(db, owner, (tx) =>
        rpc<{ created: number; errors: unknown[] }>(tx, 'import_products', { p: { business_id: biz, rows } }),
      )
      expect(r.errors).toEqual([])
      expect(r.created).toBe(500)
    }
    const importMs = performance.now() - started

    const s0 = performance.now()
    const res = await asUser(db, owner, (tx) =>
      rpc<{ total: number }>(tx, 'search_products', { p_business: biz, p_query: 'charger', p_limit: 50 }),
    )
    const searchMs = performance.now() - s0
    expect(res.total).toBe(2500)

    console.log(`import ${total}: ${(importMs / 1000).toFixed(1)} s; search: ${searchMs.toFixed(0)} ms`)
    expect(importMs).toBeLessThan(480_000) // 8 minutes on PGlite (measured 97–232 s); hosted Postgres is far faster
  })
})
