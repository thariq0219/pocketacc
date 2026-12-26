import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/** Registration with the business address, and activation by the platform admin. */
let db: PGlite
let admin: string, owner: string, other: string

const as = <T>(user: string | null, fn: string, args: Record<string, unknown> = {}) =>
  asUser(db, user, (tx) => rpc<T>(tx, fn, args))
const one = async <T>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows[0]

beforeAll(async () => {
  db = await createDb()
  admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  other = await createUser(db)
})

describe('registering with an address', () => {
  it('checks the name before the business exists, then keeps it', async () => {
    expect(await as(owner, 'subdomain_free', { p_subdomain: ' Corner-Shop ' })).toBe('ok')
    expect(await as(owner, 'subdomain_free', { p_subdomain: 'www' })).toBe('reserved')
    expect(await as(owner, 'subdomain_free', { p_subdomain: 'a' })).toBe('invalid')
    await expect(as(null, 'subdomain_free', { p_subdomain: 'corner-shop' })).rejects.toThrow()

    const biz = await registerApprovedBusiness(db, owner, admin, { name_en: 'Corner Shop', subdomain: ' Corner-Shop ' })
    expect(await one<{ subdomain: string }>('select subdomain from public.businesses where id = $1', [biz])).toEqual({
      subdomain: 'corner-shop',
    })
    expect(await as(other, 'subdomain_free', { p_subdomain: 'corner-shop' })).toBe('taken')
    await expect(
      registerApprovedBusiness(db, other, admin, { name_en: 'Other Corner', mobile: '+96899000111', subdomain: 'corner-shop' }),
    ).rejects.toThrow(/subdomain_taken/)
    await expect(
      registerApprovedBusiness(db, other, admin, { name_en: 'Other Corner', mobile: '+96899000111', subdomain: 'admin' }),
    ).rejects.toThrow(/subdomain_reserved/)
    // Chosen once: the owner cannot change it afterwards.
    await expect(as(owner, 'set_business_subdomain', { p_business: biz, p_subdomain: 'corner2' })).rejects.toThrow(
      /subdomain_locked/,
    )
  })

  it('still registers without an address', async () => {
    const biz = await registerApprovedBusiness(db, other, admin, { name_en: 'No Address', mobile: '+96899000222' })
    expect(await one('select subdomain from public.businesses where id = $1', [biz])).toEqual({ subdomain: null })
  })
})

describe('activation', () => {
  it('turns a trial into an active subscription, and renews from the end date', async () => {
    const o = await createUser(db)
    const biz = await registerApprovedBusiness(db, o, admin, { name_en: 'Trial Co', mobile: '+96899000333' })
    await as(admin, 'admin_set_user_limit', { p_business: biz, p_max_users: 25 })
    expect(await one('select status from public.businesses where id = $1', [biz])).toEqual({ status: 'trial' })

    await expect(as(o, 'admin_activate_business', { p_business: biz })).rejects.toThrow(/forbidden/)
    await expect(as(admin, 'admin_activate_business', { p_business: biz, p_days: 0 })).rejects.toThrow(/invalid_days/)

    const ends = await as<string>(admin, 'admin_activate_business', { p_business: biz, p_days: 365 })
    expect(await one('select status from public.businesses where id = $1', [biz])).toEqual({ status: 'active' })
    const sub = await one<{ status: string; max_users: number; grace_days: number; days: number }>(
      `select s.status, s.max_users, s.grace_days, round(extract(epoch from s.ends_at - now()) / 86400)::int days
         from public.subscriptions s where s.business_id = $1 and s.is_current`,
      [biz],
    )
    expect(sub).toEqual({ status: 'active', max_users: 25, grace_days: 7, days: 365 })
    const mine = await asUser(db, o, (tx) =>
      tx.query('select business_status, access from public.my_memberships() where business_id = $1', [biz]),
    )
    expect(mine.rows).toEqual([{ business_status: 'active', access: 'full' }])

    const renewed = await as<string>(admin, 'admin_activate_business', { p_business: biz, p_days: 30 })
    expect(new Date(renewed).getTime() - new Date(ends).getTime()).toBe(30 * 86400_000)
    const events = await db.query<{ event: string }>(
      'select event from public.subscription_events where business_id = $1 order by at, event',
      [biz],
    )
    expect(events.rows.map((r) => r.event)).toEqual(expect.arrayContaining(['created', 'activated', 'renewed']))
  })
})
