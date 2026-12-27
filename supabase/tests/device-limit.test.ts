import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/** A business registers only as many devices as its subscription allows (trial: 2). */
let db: PGlite
let admin: string, owner: string, biz: string, branch: string

const as = <T>(user: string, fn: string, args: Record<string, unknown> = {}) => asUser(db, user, (tx) => rpc<T>(tx, fn, args))
const register = (label: string) =>
  as<{ id: string; device_code: string }>(owner, 'register_device', { p_business: biz, p_branch: branch, p_label: label })
const usage = async () => as<{ max_devices: number; devices_used: number }>(owner, 'my_subscription', { p_business: biz })

beforeAll(async () => {
  db = await createDb()
  admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  biz = await registerApprovedBusiness(db, owner, admin)
  branch = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [biz])).rows[0].id
})

describe('device limit', () => {
  it('stops at the limit; removing a device frees its place; the admin can allow more', async () => {
    const d1 = await register('Counter')
    await register('Phone')
    expect(await usage()).toMatchObject({ max_devices: 2, devices_used: 2 })
    await expect(register('Tablet')).rejects.toThrow(/device_limit_reached/)

    await as(owner, 'revoke_device', { p_device: d1.id })
    expect(await usage()).toMatchObject({ devices_used: 1 })
    await register('Tablet')
    await expect(register('Laptop')).rejects.toThrow(/device_limit_reached/)

    await as(admin, 'admin_set_limits', { p_business: biz, p_max_users: 5, p_max_branches: 1, p_max_devices: 3 })
    const d4 = await register('Laptop')
    expect(d4.device_code).toMatch(/^D\d{2}$/)
    expect(await usage()).toMatchObject({ max_devices: 3, devices_used: 3 })
  })

  it('a lower limit keeps the devices already registered working, and only stops new ones', async () => {
    await as(admin, 'admin_set_limits', { p_business: biz, p_max_users: 5, p_max_branches: 1, p_max_devices: 1 })
    expect(await usage()).toMatchObject({ max_devices: 1, devices_used: 3 })
    const active = await db.query<{ n: number }>(
      "select count(*)::int n from public.device_registrations where business_id = $1 and status = 'active'",
      [biz],
    )
    expect(active.rows[0].n).toBe(3)
    await expect(register('One more')).rejects.toThrow(/device_limit_reached/)
  })
})
