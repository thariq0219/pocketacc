import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/** Phase 7: the admin console data, limits, trials, admin-created businesses, and expiry → read-only. */
let db: PGlite
let admin: string, owner: string, biz: string, branch: string

const as = <T>(user: string, fn: string, args: Record<string, unknown> = {}) => asUser(db, user, (tx) => rpc<T>(tx, fn, args))
const rows = <T>(user: string, sql: string, params: unknown[] = []) =>
  asUser(db, user, async (tx) => (await tx.query<T>(sql, params)).rows)
const overview = (user = admin) =>
  rows<Record<string, unknown>>(user, 'select * from public.admin_business_overview() where business_id = $1', [biz])
const access = async (user: string, b = biz) => (await rows<{ a: string }>(user, 'select app.business_access($1) a', [b]))[0].a
const goods = async () =>
  (await db.query<{ id: string }>("select id from public.expense_categories where code = 'goods' and business_id is null"))
    .rows[0].id
const bill = async () =>
  as(owner, 'save_bill', {
    p: {
      business_id: biz,
      branch_id: branch,
      supplier_name: 'Wholesaler',
      invoice_date: (await db.query<{ d: string }>('select app.business_today($1)::text d', [biz])).rows[0].d,
      category_id: await goods(),
      net: '10',
      idempotency_key: crypto.randomUUID(),
    },
  })

beforeAll(async () => {
  db = await createDb()
  admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  biz = await registerApprovedBusiness(db, owner, admin)
  branch = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [biz])).rows[0].id
})

describe('admin console', () => {
  it('shows each business with its plan, state, limits and usage; nobody else sees it', async () => {
    const [o] = await overview()
    expect(o).toMatchObject({
      plan_code: 'trial',
      subscription_status: 'trial',
      state: 'trial',
      max_users: 5,
      users_used: 1,
      branches_used: 1,
      devices_used: 0,
    })
    expect(await overview(owner)).toEqual([])
  })

  it('limits: set by the admin only, within bounds', async () => {
    await expect(
      as(owner, 'admin_set_limits', { p_business: biz, p_max_users: 9, p_max_branches: 2, p_max_devices: 4 }),
    ).rejects.toThrow(/forbidden/)
    await expect(
      as(admin, 'admin_set_limits', { p_business: biz, p_max_users: 0, p_max_branches: 2, p_max_devices: 4 }),
    ).rejects.toThrow(/invalid_limits/)
    await as(admin, 'admin_set_limits', { p_business: biz, p_max_users: 9, p_max_branches: 2, p_max_devices: 4 })
    expect((await overview())[0]).toMatchObject({ max_users: 9, max_branches: 2, max_devices: 4 })
  })

  it('a trial can be extended, from its end date', async () => {
    const [before] = await overview()
    const ends = await as<string>(admin, 'admin_extend_trial', { p_business: biz, p_days: 10 })
    expect(new Date(ends).getTime() - new Date(before.ends_at as string).getTime()).toBe(10 * 86400_000)
    await expect(as(admin, 'admin_extend_trial', { p_business: biz, p_days: 0 })).rejects.toThrow(/invalid_days/)
    await expect(as(owner, 'admin_extend_trial', { p_business: biz, p_days: 5 })).rejects.toThrow(/forbidden/)
  })
})

describe('expiry → read-only, enforced by the database', () => {
  it('past the end: grace keeps writing; after grace the business is read-only until renewed', async () => {
    expect(await access(owner)).toBe('full')
    await bill()

    // Ended yesterday, 7 grace days: still writable, and the owner is warned.
    await db.query(
      "update public.subscriptions set status = 'active', starts_at = now() - interval '60 days', ends_at = now() - interval '1 day', grace_days = 7 where business_id = $1 and is_current",
      [biz],
    )
    expect(await access(owner)).toBe('full')
    expect(await as(owner, 'my_subscription', { p_business: biz })).toMatchObject({ state: 'grace' })
    await bill()

    // Past grace: reads still work, every write is refused.
    await db.query("update public.subscriptions set ends_at = now() - interval '8 days' where business_id = $1 and is_current", [
      biz,
    ])
    expect(await access(owner)).toBe('read_only')
    expect(await as(owner, 'my_subscription', { p_business: biz })).toMatchObject({ state: 'expired' })
    await expect(bill()).rejects.toThrow(/forbidden/)
    await expect(
      as(owner, 'create_invitation', { p_business: biz, p_email: 'late@example.test', p_role_code: 'cashier' }),
    ).rejects.toThrow(/forbidden/)
    expect((await rows(owner, 'select id from public.purchases where business_id = $1', [biz])).length).toBe(2)
    expect((await overview())[0]).toMatchObject({ state: 'expired' })

    // Renewal opens it again.
    await as(admin, 'admin_activate_business', { p_business: biz, p_days: 30 })
    expect(await access(owner)).toBe('full')
    await bill()
  })

  it('my_subscription is only for members', async () => {
    const stranger = await createUser(db)
    expect(await as(stranger, 'my_subscription', { p_business: biz })).toBeNull()
  })
})

describe('admin creates a business for a customer', () => {
  it('creates it on a trial with an owner invitation; the owner joins with that email', async () => {
    const r = await as<{ id: string; token: string }>(admin, 'admin_create_business', {
      p: {
        name_en: 'Muscat Corner',
        owner_name: 'Salim',
        mobile: '+96899112233',
        email: 'Salim@Example.test',
        subdomain: 'muscat-corner',
        edition: 'simple',
      },
    })
    expect(r.token).toMatch(/^[0-9a-f]{64}$/)
    const b = (
      await db.query<Record<string, unknown>>(
        'select status, registration_source, subdomain, edition, email from public.businesses where id = $1',
        [r.id],
      )
    ).rows[0]
    expect(b).toEqual({
      status: 'trial',
      registration_source: 'admin',
      subdomain: 'muscat-corner',
      edition: 'simple',
      email: 'salim@example.test',
    })
    // The admin is not a member of it.
    expect((await rows(admin, 'select 1 from public.business_members where business_id = $1', [r.id])).length).toBe(0)

    const wrong = await createUser(db, { email: 'other@example.test' })
    await expect(as(wrong, 'accept_invitation', { p_token: r.token })).rejects.toThrow(/invitation_email_mismatch/)
    const salim = await createUser(db, { email: 'salim@example.test' })
    await as(salim, 'accept_invitation', { p_token: r.token })
    const m = await rows<{ role_code: string; access: string }>(
      salim,
      'select role_code, access from public.my_memberships() where business_id = $1',
      [r.id],
    )
    expect(m).toEqual([{ role_code: 'owner', access: 'full' }])
  })

  it('checks the input and is admin only', async () => {
    const p = { name_en: 'X Shop', owner_name: 'Owner', mobile: '+96899000000', email: 'x@example.test' }
    await expect(as(owner, 'admin_create_business', { p })).rejects.toThrow(/forbidden/)
    await expect(as(admin, 'admin_create_business', { p: { ...p, email: 'nope' } })).rejects.toThrow(/invalid_email/)
    await expect(as(admin, 'admin_create_business', { p: { ...p, subdomain: 'muscat-corner' } })).rejects.toThrow(
      /subdomain_taken/,
    )
    await expect(as(admin, 'admin_create_business', { p: { ...p, edition: 'deluxe' } })).rejects.toThrow(/invalid_edition/)
  })
})
