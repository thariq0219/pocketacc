import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/**
 * Phase 4e: staff management and the 5-user limit.
 */

type Team = {
  limit: number
  used: number
  members: { id: string; email: string; role_code: string; status: string; is_me: boolean; manageable: boolean }[]
  invitations: { id: string; email: string; role_code: string }[]
  roles: { code: string }[]
}

let db: PGlite
let admin: string, owner: string, manager: string, cashier: string, ownerB: string
let biz: string, bizB: string, branch: string

const as = <T>(user: string, fn: string, args: Record<string, unknown> = {}) => asUser(db, user, (tx) => rpc<T>(tx, fn, args))
const team = (user = owner, business = biz) => as<Team>(user, 'team_overview', { p_business: business })
const invite = (email: string, role: string, by = owner) =>
  as<string>(by, 'create_invitation', { p_business: biz, p_email: email, p_role_code: role })

beforeAll(async () => {
  db = await createDb()
  admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  manager = await createUser(db, { email: 'manager-st@example.test' })
  cashier = await createUser(db, { email: 'cashier-st@example.test' })
  ownerB = await createUser(db)
  biz = await registerApprovedBusiness(db, owner, admin)
  bizB = await registerApprovedBusiness(db, ownerB, admin)
  branch = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [biz])).rows[0].id
  await as(manager, 'accept_invitation', { p_token: await invite('manager-st@example.test', 'manager') })
  await as(cashier, 'accept_invitation', { p_token: await invite('cashier-st@example.test', 'cashier') })
})

describe('team overview', () => {
  it('lists members, the limit of 5 and the roles the user may grant', async () => {
    const t = await team()
    expect(t.limit).toBe(5)
    expect(t.used).toBe(3)
    expect(t.members.map((m) => m.role_code).sort()).toEqual(['cashier', 'manager', 'owner'])
    expect(t.members.find((m) => m.is_me)).toMatchObject({ role_code: 'owner', manageable: false })
    expect(t.roles.map((r) => r.code)).toEqual(expect.arrayContaining(['owner', 'manager', 'cashier', 'inventory']))
  })

  it('managers cannot see or grant roles above their own', async () => {
    const perms = await as<string[]>(manager, 'my_permissions', { p_business: biz })
    if (!perms.includes('user.manage')) {
      await expect(team(manager)).rejects.toThrow(/forbidden/)
      return
    }
    const t = await team(manager)
    expect(t.roles.map((r) => r.code)).not.toContain('owner')
    expect(t.members.find((m) => m.role_code === 'owner')?.manageable).toBe(false)
  })

  it('is refused to cashiers and other businesses', async () => {
    await expect(team(cashier)).rejects.toThrow(/forbidden/)
    await expect(team(ownerB)).rejects.toThrow(/forbidden/)
  })
})

describe('user limit', () => {
  it('counts open invitations and stops at 5', async () => {
    await invite('four@example.test', 'cashier')
    await invite('five@example.test', 'inventory')
    expect((await team()).used).toBe(5)
    await expect(invite('six@example.test', 'cashier')).rejects.toThrow(/user_limit_reached/)
  })

  it('revoking an invitation frees the slot', async () => {
    const t = await team()
    const inv = t.invitations.find((i) => i.email === 'five@example.test')!
    await expect(as(cashier, 'revoke_invitation', { p_invitation: inv.id })).rejects.toThrow(/forbidden/)
    await as(owner, 'revoke_invitation', { p_invitation: inv.id })
    await expect(as(owner, 'revoke_invitation', { p_invitation: inv.id })).rejects.toThrow(/invitation_invalid/)
    expect((await team()).used).toBe(4)
  })

  it('re-activating a suspended member needs a free slot', async () => {
    const t = await team()
    const c = t.members.find((m) => m.role_code === 'cashier')!
    await as(owner, 'set_member_status', { p_member: c.id, p_status: 'suspended' })
    await invite('fill-1@example.test', 'cashier')
    await invite('fill-2@example.test', 'cashier')
    await expect(as(owner, 'set_member_status', { p_member: c.id, p_status: 'active' })).rejects.toThrow(/user_limit_reached/)
  })

  it('only the platform admin can raise the limit', async () => {
    await expect(as(owner, 'admin_set_user_limit', { p_business: biz, p_max_users: 50 })).rejects.toThrow(/forbidden/)
    await expect(as(admin, 'admin_set_user_limit', { p_business: biz, p_max_users: 0 })).rejects.toThrow(/invalid_user_limit/)
    await as(admin, 'admin_set_user_limit', { p_business: biz, p_max_users: 8 })
    const limits = await asUser(
      db,
      admin,
      async (tx) =>
        (await tx.query<{ business_id: string; max_users: number; used: number }>('select * from public.admin_user_limits()'))
          .rows,
    )
    expect(limits.find((l) => l.business_id === biz)).toMatchObject({ max_users: 8 })
    expect(limits.find((l) => l.business_id === bizB)).toMatchObject({ max_users: 5, used: 1 })
    await expect(asUser(db, owner, (tx) => tx.query('select * from public.admin_user_limits()'))).rejects.toThrow(/forbidden/)
    await invite('six@example.test', 'cashier')
  })
})

describe('branch access', () => {
  it('limits a member to chosen branches of the same business', async () => {
    const c = (await team()).members.find((m) => m.role_code === 'manager')!
    const branchB = (await db.query<{ id: string }>('select id from public.branches where business_id = $1', [bizB])).rows[0].id
    await expect(as(owner, 'set_member_branches', { p_member: c.id, p_branch_ids: [branchB] })).rejects.toThrow(
      /branch_not_in_business/,
    )
    await as(owner, 'set_member_branches', { p_member: c.id, p_branch_ids: [branch] })
    const row = (await db.query<{ branch_ids: string[] }>('select branch_ids from public.business_members where id = $1', [c.id]))
      .rows[0]
    expect(row.branch_ids).toEqual([branch])
    await as(owner, 'set_member_branches', { p_member: c.id, p_branch_ids: null })
  })
})
