import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite, type Transaction } from '@electric-sql/pglite'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'

const root = join(import.meta.dirname, '..', '..')
const migrationsDir = join(root, 'migrations')

export type Tx = Transaction

/** Fresh in-memory Postgres with the Supabase shim and every migration applied in order. */
export async function createDb(): Promise<PGlite> {
  const db = new PGlite({ extensions: { pg_trgm } })
  await db.exec(readFileSync(join(import.meta.dirname, 'supabase-shim.sql'), 'utf8'))
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
  for (const file of files) {
    try {
      await db.exec(readFileSync(join(migrationsDir, file), 'utf8'))
    } catch (err) {
      throw new Error(`Migration ${file} failed: ${(err as Error).message}`)
    }
  }
  return db
}

let userCounter = 0

/** Insert an auth user (the profile is created by the trigger). Returns its id. */
export async function createUser(
  db: PGlite,
  opts: { email?: string; confirmed?: boolean; fullName?: string; admin?: boolean } = {},
): Promise<string> {
  userCounter += 1
  const id = crypto.randomUUID()
  const email = opts.email ?? `user${userCounter}-${id.slice(0, 6)}@example.test`
  await db.query(
    `insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
     values ($1, $2, $3, $4)`,
    [id, email, opts.confirmed === false ? null : new Date().toISOString(), { full_name: opts.fullName ?? 'Test User' }],
  )
  if (opts.admin) {
    await db.query('update public.profiles set is_platform_admin = true where id = $1', [id])
  }
  return id
}

/**
 * Run `fn` as an authenticated API user (role `authenticated`, JWT sub = userId),
 * exactly as PostgREST would. Everything is rolled back afterwards unless `commit` is true.
 */
export async function asUser<T>(
  db: PGlite,
  userId: string | null,
  fn: (tx: Tx) => Promise<T>,
  { commit = true }: { commit?: boolean } = {},
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.exec(userId ? 'set local role authenticated' : 'set local role anon')
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify(userId ? { sub: userId, role: 'authenticated' } : { role: 'anon' }),
    ])
    const result = await fn(tx)
    if (!commit) await tx.rollback()
    return result
  })
}

export async function rpc<T = unknown>(tx: Tx, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const names = Object.keys(args)
  const params = names.map((n, i) => `${n} => $${i + 1}`).join(', ')
  const res = await tx.query<{ r: T }>(`select public.${fn}(${params}) as r`, Object.values(args))
  return res.rows[0]?.r as T
}

export const sampleBusiness = (overrides: Record<string, unknown> = {}) => ({
  name_en: `Shop ${Math.random().toString(36).slice(2, 8)}`,
  name_ar: 'متجر',
  business_type: 'mobile',
  owner_name: 'Test Owner',
  mobile: `+9689${Math.floor(1000000 + Math.random() * 8999999)}`,
  email: 'owner@example.test',
  address: { city: 'Muscat' },
  ...overrides,
})

/** Register a business as `owner` and (optionally) approve it into trial as a platform admin. */
export async function registerApprovedBusiness(
  db: PGlite,
  owner: string,
  admin: string,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const id = await asUser(db, owner, (tx) => rpc<string>(tx, 'register_business', { p_business: sampleBusiness(overrides) }))
  await asUser(db, admin, (tx) => rpc(tx, 'admin_set_business_status', { p_business: id, p_status: 'trial' }))
  return id
}
