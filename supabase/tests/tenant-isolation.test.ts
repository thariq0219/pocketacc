import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/**
 * Cross-tenant isolation (spec §4, §19, §30.2). These tests are merge-blocking.
 * Owner A and owner B each have a business; neither may read or change the other's data.
 */
describe('tenant isolation', () => {
  let db: PGlite
  let admin: string, ownerA: string, ownerB: string, outsider: string
  let bizA: string, bizB: string

  beforeAll(async () => {
    db = await createDb()
    admin = await createUser(db, { admin: true })
    ownerA = await createUser(db)
    ownerB = await createUser(db)
    outsider = await createUser(db)
    bizA = await registerApprovedBusiness(db, ownerA, admin)
    bizB = await registerApprovedBusiness(db, ownerB, admin)
  })

  // Every tenant-scoped table: a member of A must see zero rows belonging to B.
  const tenantTables = [
    'branches',
    'business_members',
    'tax_configurations',
    'numbering_settings',
    'subscriptions',
    'subscription_events',
    'document_sequences',
    'invitations',
    'device_registrations',
  ]

  it.each(tenantTables)('owner A cannot read business B rows in %s', async (table) => {
    const count = await asUser(
      db,
      ownerA,
      async (tx) =>
        (await tx.query<{ n: number }>(`select count(*)::int as n from public.${table} where business_id = $1`, [bizB])).rows[0]
          .n,
    )
    expect(count).toBe(0)
  })

  it('owner A sees only their own business', async () => {
    const rows = await asUser(db, ownerA, async (tx) => (await tx.query<{ id: string }>('select id from public.businesses')).rows)
    expect(rows.map((r) => r.id)).toEqual([bizA])
  })

  it('a user with no membership sees no businesses or branches', async () => {
    const n = await asUser(db, outsider, async (tx) => {
      const b = await tx.query<{ n: number }>('select count(*)::int as n from public.businesses')
      const br = await tx.query<{ n: number }>('select count(*)::int as n from public.branches')
      return b.rows[0].n + br.rows[0].n
    })
    expect(n).toBe(0)
  })

  it('anonymous requests cannot read any table', async () => {
    await expect(asUser(db, null, (tx) => tx.query('select * from public.businesses'))).rejects.toThrow(/permission denied/)
    await expect(asUser(db, null, (tx) => tx.query('select * from public.profiles'))).rejects.toThrow(/permission denied/)
  })

  it('anonymous requests may call only the health check', async () => {
    const h = await asUser(db, null, (tx) => rpc<{ ok: boolean }>(tx, 'health'))
    expect(h.ok).toBe(true)
  })

  it('anonymous requests cannot call RPCs', async () => {
    await expect(asUser(db, null, (tx) => rpc(tx, 'my_memberships'))).rejects.toThrow(/permission denied/)
  })

  it('owner A cannot update business B', async () => {
    const updated = await asUser(
      db,
      ownerA,
      async (tx) => (await tx.query(`update public.businesses set name_en = 'hacked' where id = $1`, [bizB])).affectedRows,
    )
    expect(updated).toBe(0)
  })

  it('owner A cannot insert a branch into business B', async () => {
    await expect(
      asUser(db, ownerA, (tx) =>
        tx.query(`insert into public.branches (business_id, code, name_en) values ($1, 'X1', 'Evil')`, [bizB]),
      ),
    ).rejects.toThrow(/row-level security/)
  })

  it('owner A cannot add tax rates to business B', async () => {
    await expect(
      asUser(db, ownerA, (tx) =>
        tx.query(
          `insert into public.tax_configurations (business_id, code, kind, name_en, name_ar, rate, effective_from)
           values ($1, 'EVIL', 'standard', 'x', 'x', 99, current_date)`,
          [bizB],
        ),
      ),
    ).rejects.toThrow(/row-level security/)
  })

  it('owner A cannot invite users into business B', async () => {
    await expect(
      asUser(db, ownerA, (tx) =>
        rpc(tx, 'create_invitation', { p_business: bizB, p_email: 'x@example.test', p_role_code: 'cashier' }),
      ),
    ).rejects.toThrow(/app_error:forbidden/)
  })

  it('owner A gets no permissions in business B', async () => {
    const perms = await asUser(db, ownerA, (tx) => rpc<string[]>(tx, 'my_permissions', { p_business: bizB }))
    expect(perms).toEqual([])
  })

  it('owner A cannot see owner B profile', async () => {
    const n = await asUser(
      db,
      ownerA,
      async (tx) =>
        (await tx.query<{ n: number }>('select count(*)::int as n from public.profiles where id = $1', [ownerB])).rows[0].n,
    )
    expect(n).toBe(0)
  })

  it('clients cannot write membership, subscription or audit tables directly', async () => {
    await expect(
      asUser(db, ownerA, (tx) =>
        tx.query(
          `insert into public.business_members (business_id, user_id, role_id)
           select $1, $2, id from public.roles where code = 'owner' and business_id is null`,
          [bizB, ownerA],
        ),
      ),
    ).rejects.toThrow(/permission denied/)
    await expect(
      asUser(db, ownerA, (tx) => tx.query(`update public.subscriptions set ends_at = now() + interval '10 years'`)),
    ).rejects.toThrow(/permission denied/)
    await expect(asUser(db, ownerA, (tx) => tx.query('select * from audit.audit_logs'))).rejects.toThrow(/permission denied/)
  })

  it('every table in public has RLS enabled', async () => {
    const res = await db.query<{ tablename: string }>(
      `select tablename from pg_tables where schemaname in ('public', 'audit') and not rowsecurity`,
    )
    expect(res.rows).toEqual([])
  })
})
