import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { createDb } from './support/db'

/**
 * Rules every migration must keep (Phase 8). These read the catalog after all migrations, so a
 * new table, function or grant that breaks one fails here, whatever feature it belongs to.
 */
let db: PGlite
const list = async (sql: string) => (await db.query<{ x: string }>(sql)).rows.map((r) => r.x).sort()

/** Public functions meant for signed-out visitors: business address lookup, health check,
 *  invitation preview, and the public invoice page behind the QR code. */
const ANON_FUNCTIONS = ['business_by_subdomain(text)', 'health()', 'invitation_preview(text)', 'public_document(text)']

/** Master data signed-in users may insert or update column by column, under RLS write policies. */
const DIRECT_WRITES = [
  'branches:INSERT',
  'branches:UPDATE',
  'brands:INSERT',
  'brands:UPDATE',
  'businesses:UPDATE',
  'categories:INSERT',
  'categories:UPDATE',
  'numbering_settings:UPDATE',
  'profiles:UPDATE',
  'suppliers:INSERT',
  'suppliers:UPDATE',
  'tax_configurations:INSERT',
  'tax_configurations:UPDATE',
  'units:INSERT',
  'units:UPDATE',
]

beforeAll(async () => {
  db = await createDb()
})

describe('security invariants', () => {
  it('row-level security is on for every table in public', async () => {
    expect(
      await list(`select c.relname x from pg_class c join pg_namespace n on n.oid = c.relnamespace
                   where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity`),
    ).toEqual([])
  })

  it('every security definer function pins its search_path', async () => {
    expect(
      await list(`select p.oid::regprocedure::text x from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                   where n.nspname in ('public', 'app') and p.prosecdef
                     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')`),
    ).toEqual([])
  })

  it('no function in public or app is executable by PUBLIC (every grant is explicit)', async () => {
    // A null ACL means the built-in default, which includes PUBLIC.
    expect(
      await list(`select p.oid::regprocedure::text x from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                   where n.nspname in ('public', 'app')
                     and (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'))`),
    ).toEqual([])
  })

  it('signed-out visitors can call only the public pages functions, and no table', async () => {
    expect(
      await list(`select p.oid::regprocedure::text x from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                   where n.nspname in ('public', 'app') and has_function_privilege('anon', p.oid, 'execute')`),
    ).toEqual([...ANON_FUNCTIONS].sort())
    expect(
      await list(`select table_name || ':' || privilege_type x from information_schema.role_table_grants
                        where grantee = 'anon' and table_schema in ('public', 'app')`),
    ).toEqual([])
    expect(await list(`select 'app' x where has_schema_privilege('anon', 'app', 'usage')`)).toEqual([])
  })

  it('signed-in users have no table-wide writes; direct column writes only on master data, each behind a write policy', async () => {
    expect(
      await list(`select table_name || ':' || privilege_type x from information_schema.role_table_grants
                   where grantee = 'authenticated' and table_schema in ('public', 'app')
                     and privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')`),
    ).toEqual([])
    // Sales, purchases, stock, payments and every money record are written only through RPCs.
    expect(
      await list(`select distinct table_name || ':' || privilege_type x from information_schema.role_column_grants
                   where grantee = 'authenticated' and table_schema in ('public', 'app')
                     and privilege_type in ('INSERT', 'UPDATE')`),
    ).toEqual([...DIRECT_WRITES].sort())
    const withoutPolicy = await db.query<{ x: string }>(
      `select g.x from unnest($1::text[]) g(x)
        where not exists (select 1 from pg_policies p
                           where p.schemaname = 'public' and p.tablename = split_part(g.x, ':', 1)
                             and p.cmd in (split_part(g.x, ':', 2), 'ALL'))`,
      [DIRECT_WRITES],
    )
    expect(withoutPolicy.rows).toEqual([])
  })

  it('every app helper used by a policy, a column default or a security invoker function is granted to authenticated', async () => {
    const policies = (
      await db.query<{ t: string }>(
        `select coalesce(qual, '') || ' ' || coalesce(with_check, '') t from pg_policies where schemaname in ('public', 'storage')`,
      )
    ).rows.map((r) => r.t)
    const defaults = (
      await db.query<{ t: string }>(
        `select pg_get_expr(d.adbin, d.adrelid) t from pg_attrdef d join pg_class c on c.oid = d.adrelid
        join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public'`,
      )
    ).rows.map((r) => r.t)
    const invokers = (
      await db.query<{ t: string }>(
        `select p.prosrc t from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public', 'app') and not p.prosecdef and p.prokind = 'f'
          and has_function_privilege('authenticated', p.oid, 'execute')`,
      )
    ).rows.map((r) => r.t)
    const used = new Set(
      [...policies, ...defaults, ...invokers].flatMap((t) => [...t.matchAll(/\bapp\.([a-z_0-9]+)\s*\(/g)].map((m) => m[1])),
    )
    expect(used.size).toBeGreaterThan(5)
    const missing = await list(
      `select distinct p.proname x from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'app' and p.proname = any($1) and not has_function_privilege('authenticated', p.oid, 'execute')`.replace(
        '$1',
        `array[${[...used].map((u) => `'${u}'`).join(',')}]`,
      ),
    )
    expect(missing).toEqual([])
  })

  it('every table with a read policy for signed-in users can actually be read by them (table or column grant)', async () => {
    expect(
      await list(`select distinct c.relname x from pg_policies p
                    join pg_class c on c.relname = p.tablename
                    join pg_namespace n on n.oid = c.relnamespace and n.nspname = p.schemaname
                   where p.schemaname = 'public' and p.cmd in ('SELECT', 'ALL')
                     and ('authenticated' = any(p.roles) or 'public' = any(p.roles))
                     and not has_any_column_privilege('authenticated', c.oid, 'select')`),
    ).toEqual([])
  })

  it('internal write helpers cannot be called by a signed-in user directly', async () => {
    for (const f of [
      'start_trial',
      'post_movement',
      'rebuild_stock_balances',
      'seed_business_defaults',
      'audit',
      'next_document_number',
    ]) {
      const r = await db.query<{ ok: boolean }>(
        `select bool_or(has_function_privilege('authenticated', p.oid, 'execute')) ok from pg_proc p
          join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and p.proname = $1`,
        [f],
      )
      expect({ f, ok: r.rows[0].ok }).toEqual({ f, ok: false })
    }
  })
})
