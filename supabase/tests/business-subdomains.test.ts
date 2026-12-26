import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/** Business addresses (<name>.pocketacc.app): choosing a name, the rules, and the public lookup. */
let db: PGlite
let admin: string, owner: string, cashier: string, ownerB: string
let biz: string, bizB: string

const as = <T>(user: string | null, fn: string, args: Record<string, unknown> = {}) =>
  asUser(db, user, (tx) => rpc<T>(tx, fn, args))

beforeAll(async () => {
  db = await createDb()
  admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  ownerB = await createUser(db)
  cashier = await createUser(db, { email: 'cashier-sub@example.test' })
  biz = await registerApprovedBusiness(db, owner, admin)
  bizB = await registerApprovedBusiness(db, ownerB, admin)
  const token = await as<string>(owner, 'create_invitation', {
    p_business: biz,
    p_email: 'cashier-sub@example.test',
    p_role_code: 'cashier',
  })
  await as(cashier, 'accept_invitation', { p_token: token })
})

describe('business subdomains', () => {
  it('the owner picks a name; it is normalised, unique and shown before sign-in', async () => {
    expect(await as(owner, 'subdomain_available', { p_business: biz, p_subdomain: ' Bliss ' })).toBe('ok')
    expect(await as(owner, 'set_business_subdomain', { p_business: biz, p_subdomain: ' Bliss ' })).toBe('bliss')

    // Signed out, the address brands the sign-in page: id, names and logo only.
    const pub = await as<Record<string, unknown>>(null, 'business_by_subdomain', { p_subdomain: 'BLISS' })
    expect(pub).toMatchObject({ id: biz })
    expect(Object.keys(pub).sort()).toEqual(['icon_path', 'id', 'logo_path', 'name_ar', 'name_en'])
    expect(await as(null, 'business_by_subdomain', { p_subdomain: 'nobody' })).toBeNull()

    // Another business cannot take it.
    expect(await as(ownerB, 'subdomain_available', { p_business: bizB, p_subdomain: 'bliss' })).toBe('taken')
    await expect(as(ownerB, 'set_business_subdomain', { p_business: bizB, p_subdomain: 'bliss' })).rejects.toThrow(
      /subdomain_taken/,
    )
    // Saving the same name again is fine; the change is audited once.
    await as(owner, 'set_business_subdomain', { p_business: biz, p_subdomain: 'bliss' })
    const audits = await db.query<{ n: number }>(
      `select count(*)::int as n from audit.audit_logs where business_id = $1 and action = 'business.subdomain_changed'`,
      [biz],
    )
    expect(audits.rows[0].n).toBe(1)
  })

  it('rejects reserved and badly formed names', async () => {
    for (const bad of ['ab', '-shop', 'shop-', 'my_shop', 'xn--abc', 'a'.repeat(31), 'شوب']) {
      await expect(as(ownerB, 'set_business_subdomain', { p_business: bizB, p_subdomain: bad })).rejects.toThrow(
        /invalid_subdomain/,
      )
    }
    for (const reserved of ['app', 'inv', 'www', 'admin', 'pocketacc']) {
      expect(await as(ownerB, 'subdomain_available', { p_business: bizB, p_subdomain: reserved })).toBe('reserved')
      await expect(as(ownerB, 'set_business_subdomain', { p_business: bizB, p_subdomain: reserved })).rejects.toThrow(
        /subdomain_reserved/,
      )
    }
    expect(await as(ownerB, 'set_business_subdomain', { p_business: bizB, p_subdomain: 'gulf-mobiles-2' })).toBe('gulf-mobiles-2')
  })

  it('only owners (business.settings) or a platform admin can change it; it cannot be written directly', async () => {
    await expect(as(cashier, 'set_business_subdomain', { p_business: biz, p_subdomain: 'cashier-pick' })).rejects.toThrow(
      /forbidden/,
    )
    await expect(as(ownerB, 'set_business_subdomain', { p_business: biz, p_subdomain: 'hijack' })).rejects.toThrow(/forbidden/)
    await expect(
      asUser(db, owner, (tx) => tx.query(`update public.businesses set subdomain = 'direct' where id = $1`, [biz])),
    ).rejects.toThrow(/permission denied/)
    // Non-members learn nothing from the availability check.
    expect(await as(ownerB, 'subdomain_available', { p_business: biz, p_subdomain: 'free-name' })).toBe('invalid')
    // Once chosen, the owner cannot change or remove it.
    await expect(as(owner, 'set_business_subdomain', { p_business: biz, p_subdomain: 'bliss-oman' })).rejects.toThrow(
      /subdomain_locked/,
    )
    await expect(as(owner, 'set_business_subdomain', { p_business: biz, p_subdomain: '' })).rejects.toThrow(/subdomain_locked/)
    // A platform admin can change it; the old address now forwards to the new one.
    expect(await as(admin, 'set_business_subdomain', { p_business: biz, p_subdomain: 'bliss-oman' })).toBe('bliss-oman')
    expect(await as(null, 'business_by_subdomain', { p_subdomain: 'bliss' })).toEqual({ moved_to: 'bliss-oman' })
    expect(await as<{ id: string }>(null, 'business_by_subdomain', { p_subdomain: 'bliss-oman' })).toMatchObject({ id: biz })
    // The old name is retired: no other business can take it.
    expect(await as(ownerB, 'subdomain_available', { p_business: bizB, p_subdomain: 'bliss' })).toBe('taken')
    // Members see the address with their memberships (app.pocketacc.app forwards there).
    const mine = await asUser(db, cashier, (tx) =>
      tx.query<{ subdomain: string }>('select subdomain from public.my_memberships() where business_id = $1', [biz]),
    )
    expect(mine.rows[0].subdomain).toBe('bliss-oman')
    // The history is not readable by anyone directly.
    await expect(asUser(db, owner, (tx) => tx.query('select * from public.business_subdomain_history'))).rejects.toThrow(
      /permission denied/,
    )
    // Taking back its own old name works; it is then current again.
    expect(await as(admin, 'set_business_subdomain', { p_business: biz, p_subdomain: 'bliss' })).toBe('bliss')
    expect(await as(null, 'business_by_subdomain', { p_subdomain: 'bliss-oman' })).toEqual({ moved_to: 'bliss' })
    expect(await as<{ id: string }>(null, 'business_by_subdomain', { p_subdomain: 'bliss' })).toMatchObject({ id: biz })
  })

  it('a suspended business does not show on its address', async () => {
    await db.query(`update public.businesses set status = 'suspended' where id = $1`, [bizB])
    expect(await as(null, 'business_by_subdomain', { p_subdomain: 'gulf-mobiles-2' })).toBeNull()
    await db.query(`update public.businesses set status = 'trial' where id = $1`, [bizB])
    expect(await as<{ id: string }>(null, 'business_by_subdomain', { p_subdomain: 'gulf-mobiles-2' })).toMatchObject({
      id: bizB,
    })
  })
  it('the home-screen icon is kept in the branding folder and shown on the address', async () => {
    await expect(
      as(owner, 'update_business_settings', { p_business: biz, p_settings: { app_icon_path: `${bizB}/branding/icon.png` } }),
    ).rejects.toThrow(/invalid_setting/)
    await expect(
      as(cashier, 'update_business_settings', { p_business: biz, p_settings: { app_icon_path: `${biz}/branding/icon.png` } }),
    ).rejects.toThrow(/forbidden/)
    await as(owner, 'update_business_settings', { p_business: biz, p_settings: { app_icon_path: `${biz}/branding/icon-1.png` } })
    const row = await db.query<{ subdomain: string }>('select subdomain from public.businesses where id = $1', [biz])
    const pub = await as<Record<string, unknown>>(null, 'business_by_subdomain', { p_subdomain: row.rows[0].subdomain })
    expect(pub).toMatchObject({ id: biz, icon_path: `${biz}/branding/icon-1.png` })
  })
})
