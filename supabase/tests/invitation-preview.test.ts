import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc } from './support/db'

/** The invitation link explains itself to someone without an account yet (migration 28). */
let db: PGlite
let owner: string, biz: string

const as = <T>(user: string | null, fn: string, args: Record<string, unknown> = {}) =>
  asUser(db, user, (tx) => rpc<T>(tx, fn, args))

beforeAll(async () => {
  db = await createDb()
  const admin = await createUser(db, { admin: true })
  owner = await createUser(db)
  biz = await registerApprovedBusiness(db, owner, admin)
})

describe('invitation preview', () => {
  it('shows the business, role and invited email to the link holder, signed out', async () => {
    const token = await as<string>(owner, 'create_invitation', {
      p_business: biz,
      p_email: 'new.cashier@example.test',
      p_role_code: 'cashier',
    })
    const p = await as<Record<string, string>>(null, 'invitation_preview', { p_token: token })
    expect(p).toMatchObject({ role: 'cashier', email: 'new.cashier@example.test', state: 'open' })
    expect(p.business_en).toBeTruthy()

    const staff = await createUser(db, { email: 'new.cashier@example.test' })
    await as(staff, 'accept_invitation', { p_token: token })
    expect((await as<Record<string, string>>(null, 'invitation_preview', { p_token: token })).state).toBe('accepted')
  })

  it('a wrong token shows nothing', async () => {
    expect(await as(null, 'invitation_preview', { p_token: 'not-a-real-token' })).toBeNull()
    expect(await as(null, 'invitation_preview', { p_token: null })).toBeNull()
  })
})
