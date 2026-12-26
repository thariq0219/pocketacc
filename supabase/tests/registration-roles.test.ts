import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, createDb, createUser, registerApprovedBusiness, rpc, sampleBusiness } from './support/db'

describe('business registration', () => {
  let db: PGlite
  let admin: string

  beforeAll(async () => {
    db = await createDb()
    admin = await createUser(db, { admin: true })
  })

  it('creates a pending business with owner, branch, tax and numbering defaults', async () => {
    const owner = await createUser(db)
    const id = await asUser(db, owner, (tx) => rpc<string>(tx, 'register_business', { p_business: sampleBusiness() }))

    const r = await asUser(db, owner, async (tx) => ({
      biz: (
        await tx.query<{ status: string; currency: string; currency_decimals: number }>(
          'select status, currency, currency_decimals from public.businesses where id = $1',
          [id],
        )
      ).rows[0],
      branches: (await tx.query('select code from public.branches where business_id = $1', [id])).rows,
      tax: (
        await tx.query<{ code: string; rate: string }>(
          'select code, rate::text from public.tax_configurations where business_id = $1 order by code',
          [id],
        )
      ).rows,
      numbering: (await tx.query('select doc_type from public.numbering_settings where business_id = $1', [id])).rows,
      memberships: await rpc<unknown>(tx, 'my_memberships'),
    }))

    expect(r.biz).toEqual({ status: 'pending_approval', currency: 'OMR', currency_decimals: 3 })
    expect(r.branches).toEqual([{ code: 'B01' }])
    expect(r.tax).toEqual([
      { code: 'EXEMPT', rate: '0.000' },
      { code: 'STD', rate: '5.000' },
      { code: 'ZERO', rate: '0.000' },
    ])
    expect(r.numbering).toHaveLength(10) // includes customer_receipt (RCV-) and supplier_payment (PV-)
  })

  it('a pending business is read-only until approved (subscription enforced server-side)', async () => {
    const owner = await createUser(db)
    const id = await asUser(db, owner, (tx) => rpc<string>(tx, 'register_business', { p_business: sampleBusiness() }))
    await expect(
      asUser(db, owner, (tx) =>
        tx.query(`insert into public.branches (business_id, code, name_en) values ($1, 'B02', 'Second')`, [id]),
      ),
    ).rejects.toThrow(/row-level security/)

    await asUser(db, admin, (tx) => rpc(tx, 'admin_set_business_status', { p_business: id, p_status: 'trial' }))
    const access = await asUser(db, owner, async (tx) => await rpc<{ access: string }[] | string>(tx, 'my_memberships'))
    expect(JSON.stringify(access)).toContain('full')
  })

  it('requires a confirmed email', async () => {
    const owner = await createUser(db, { confirmed: false })
    await expect(asUser(db, owner, (tx) => rpc(tx, 'register_business', { p_business: sampleBusiness() }))).rejects.toThrow(
      /app_error:email_not_confirmed/,
    )
  })

  it('rejects duplicate CR, VAT, and name+mobile', async () => {
    const a = await createUser(db)
    const b = await createUser(db)
    await asUser(db, a, (tx) =>
      rpc(tx, 'register_business', {
        p_business: sampleBusiness({ name_en: 'Dup Shop', mobile: '+96899000001', cr_number: 'CR1234', vat_number: 'OM110000' }),
      }),
    )
    await expect(
      asUser(db, b, (tx) => rpc(tx, 'register_business', { p_business: sampleBusiness({ cr_number: 'cr1234' }) })),
    ).rejects.toThrow(/duplicate_cr/)
    await expect(
      asUser(db, b, (tx) => rpc(tx, 'register_business', { p_business: sampleBusiness({ vat_number: 'OM110000' }) })),
    ).rejects.toThrow(/duplicate_vat/)
    await expect(
      asUser(db, b, (tx) =>
        rpc(tx, 'register_business', { p_business: sampleBusiness({ name_en: ' dup shop ', mobile: '+96899000001' }) }),
      ),
    ).rejects.toThrow(/duplicate_business/)
  })

  it('validates input (bad mobile is rejected)', async () => {
    const owner = await createUser(db)
    await expect(
      asUser(db, owner, (tx) => rpc(tx, 'register_business', { p_business: sampleBusiness({ mobile: '12345' }) })),
    ).rejects.toThrow(/invalid_business_data/)
  })

  it('limits self-registration to 3 businesses per user', async () => {
    const owner = await createUser(db)
    for (let i = 0; i < 3; i++) {
      await asUser(db, owner, (tx) => rpc(tx, 'register_business', { p_business: sampleBusiness() }))
    }
    await expect(asUser(db, owner, (tx) => rpc(tx, 'register_business', { p_business: sampleBusiness() }))).rejects.toThrow(
      /registration_limit/,
    )
  })

  it('only platform admins can change business status', async () => {
    const owner = await createUser(db)
    const id = await asUser(db, owner, (tx) => rpc<string>(tx, 'register_business', { p_business: sampleBusiness() }))
    await expect(
      asUser(db, owner, (tx) => rpc(tx, 'admin_set_business_status', { p_business: id, p_status: 'active' })),
    ).rejects.toThrow(/app_error:forbidden/)
  })

  it('a user cannot make themselves platform admin', async () => {
    const u = await createUser(db)
    await expect(
      asUser(db, u, (tx) => tx.query('update public.profiles set is_platform_admin = true where id = $1', [u])),
    ).rejects.toThrow(/permission denied/)
  })

  it('suspension makes the business read-only', async () => {
    const owner = await createUser(db)
    const id = await registerApprovedBusiness(db, owner, admin)
    await asUser(db, admin, (tx) => rpc(tx, 'admin_set_business_status', { p_business: id, p_status: 'suspended' }))
    const canRead = await asUser(
      db,
      owner,
      async (tx) => (await tx.query('select id from public.businesses where id = $1', [id])).rows.length,
    )
    expect(canRead).toBe(1)
    await expect(
      asUser(db, owner, (tx) => tx.query(`update public.businesses set name_ar = 'x' where id = $1`, [id])),
    ).rejects.toThrow(/row-level security/)
  })

  it('enforces the subscription branch limit', async () => {
    const owner = await createUser(db)
    const id = await registerApprovedBusiness(db, owner, admin) // trial plan: 1 branch
    await expect(
      asUser(db, owner, (tx) =>
        tx.query(`insert into public.branches (business_id, code, name_en) values ($1, 'B02', 'Second')`, [id]),
      ),
    ).rejects.toThrow(/branch_limit_reached/)
    await db.query('update public.subscriptions set max_branches = 2 where business_id = $1', [id])
    await asUser(db, owner, (tx) =>
      tx.query(`insert into public.branches (business_id, code, name_en) values ($1, 'B02', 'Second')`, [id]),
    )
  })

  it('an expired subscription (past grace) blocks writes', async () => {
    const owner = await createUser(db)
    const id = await registerApprovedBusiness(db, owner, admin)
    await db.query(
      `update public.subscriptions set starts_at = now() - interval '30 days', ends_at = now() - interval '1 day', grace_days = 0,
       max_branches = 10 where business_id = $1`,
      [id],
    )
    await expect(
      asUser(db, owner, (tx) =>
        tx.query(`insert into public.branches (business_id, code, name_en) values ($1, 'B09', 'Late')`, [id]),
      ),
    ).rejects.toThrow(/row-level security/)
  })
})

describe('roles, invitations and escalation', () => {
  let db: PGlite
  let admin: string, owner: string, manager: string, cashier: string, biz: string
  let managerMember: string, cashierMember: string, ownerMember: string

  const memberId = async (user: string) =>
    (
      await db.query<{ id: string }>('select id from public.business_members where user_id = $1 and business_id = $2', [
        user,
        biz,
      ])
    ).rows[0].id

  const invite = (as: string, email: string, role: string) =>
    asUser(db, as, (tx) => rpc<string>(tx, 'create_invitation', { p_business: biz, p_email: email, p_role_code: role }))

  beforeAll(async () => {
    db = await createDb()
    admin = await createUser(db, { admin: true })
    owner = await createUser(db)
    manager = await createUser(db, { email: 'manager@example.test' })
    cashier = await createUser(db, { email: 'cashier@example.test' })
    biz = await registerApprovedBusiness(db, owner, admin)
    await db.query('update public.subscriptions set max_users = 50 where business_id = $1', [biz])

    const t1 = await invite(owner, 'Manager@Example.test', 'manager')
    await asUser(db, manager, (tx) => rpc(tx, 'accept_invitation', { p_token: t1 }))
    const t2 = await invite(owner, 'cashier@example.test', 'cashier')
    await asUser(db, cashier, (tx) => rpc(tx, 'accept_invitation', { p_token: t2 }))

    ownerMember = await memberId(owner)
    managerMember = await memberId(manager)
    cashierMember = await memberId(cashier)
  })

  it('invited users join with the invited role', async () => {
    const perms = await asUser(db, cashier, (tx) => rpc<string[]>(tx, 'my_permissions', { p_business: biz }))
    expect(perms).toContain('sale.create')
    expect(perms).not.toContain('user.manage')
    expect(perms).not.toContain('report.financial')
  })

  it('an invitation token works only once and only for the invited email', async () => {
    const someone = await createUser(db, { email: 'someone@example.test' })
    const other = await createUser(db, { email: 'other@example.test' })
    const token = await invite(owner, 'someone@example.test', 'cashier')
    await expect(asUser(db, other, (tx) => rpc(tx, 'accept_invitation', { p_token: token }))).rejects.toThrow(
      /invitation_email_mismatch/,
    )
    await asUser(db, someone, (tx) => rpc(tx, 'accept_invitation', { p_token: token }))
    await expect(asUser(db, someone, (tx) => rpc(tx, 'accept_invitation', { p_token: token }))).rejects.toThrow(
      /invitation_invalid/,
    )
  })

  it('the raw invitation token is never stored', async () => {
    const token = await invite(owner, 'hashcheck@example.test', 'cashier')
    const res = await db.query<{ n: number }>('select count(*)::int as n from public.invitations where token_hash = $1', [token])
    expect(res.rows[0].n).toBe(0)
  })

  it('a cashier cannot invite users', async () => {
    await expect(invite(cashier, 'x@example.test', 'cashier')).rejects.toThrow(/app_error:forbidden/)
  })

  it('a cashier cannot promote themselves or others', async () => {
    await expect(
      asUser(db, cashier, (tx) => rpc(tx, 'set_member_role', { p_member: cashierMember, p_role_code: 'owner' })),
    ).rejects.toThrow(/forbidden/)
    await expect(
      asUser(db, cashier, (tx) =>
        tx.query(
          `update public.business_members set role_id = (select id from public.roles where code = 'owner') where id = $1`,
          [cashierMember],
        ),
      ),
    ).rejects.toThrow(/permission denied/)
  })

  it('an owner cannot change their own role, and the last owner cannot be removed', async () => {
    await expect(
      asUser(db, owner, (tx) => rpc(tx, 'set_member_role', { p_member: ownerMember, p_role_code: 'cashier' })),
    ).rejects.toThrow(/cannot_change_own_role/)

    // Promote the manager to owner, then the manager tries to demote the original owner: allowed (2 owners).
    await asUser(db, owner, (tx) => rpc(tx, 'set_member_role', { p_member: managerMember, p_role_code: 'owner' }))
    await asUser(db, manager, (tx) => rpc(tx, 'set_member_role', { p_member: ownerMember, p_role_code: 'manager' }))
    // Now `manager` is the only owner; the demoted user (now manager) lacks user.manage.
    await expect(
      asUser(db, owner, (tx) => rpc(tx, 'set_member_role', { p_member: managerMember, p_role_code: 'cashier' })),
    ).rejects.toThrow(/forbidden/)
  })

  it('a suspended member loses access immediately', async () => {
    const current = await db.query<{ code: string }>(
      `select r.code from public.business_members m join public.roles r on r.id = m.role_id where m.id = $1`,
      [managerMember],
    )
    expect(current.rows[0].code).toBe('owner')
    await asUser(db, manager, (tx) => rpc(tx, 'set_member_status', { p_member: cashierMember, p_status: 'suspended' }))
    const visible = await asUser(
      db,
      cashier,
      async (tx) => (await tx.query('select id from public.businesses where id = $1', [biz])).rows.length,
    )
    expect(visible).toBe(0)
  })

  it('a manager (without user.manage) cannot grant roles', async () => {
    const m2 = await createUser(db, { email: 'm2@example.test' })
    const t = await invite(manager, 'm2@example.test', 'manager')
    await asUser(db, m2, (tx) => rpc(tx, 'accept_invitation', { p_token: t }))
    await expect(invite(m2, 'esc@example.test', 'owner')).rejects.toThrow(/forbidden/)
  })

  it('the audit log records role changes and is append-only', async () => {
    const res = await db.query<{ n: number }>(
      `select count(*)::int as n from audit.audit_logs where business_id = $1 and action = 'member.role_changed'`,
      [biz],
    )
    expect(res.rows[0].n).toBeGreaterThan(0)
    await expect(db.query('delete from audit.audit_logs')).rejects.toThrow(/immutable_record/)
  })
})

describe('document numbering settings', () => {
  let db: PGlite
  let owner: string, biz: string

  beforeAll(async () => {
    db = await createDb()
    const admin = await createUser(db, { admin: true })
    owner = await createUser(db)
    biz = await registerApprovedBusiness(db, owner, admin)
  })

  const setTemplate = (template: string, reset = 'yearly', scope = 'business') =>
    asUser(db, owner, (tx) =>
      tx.query(
        `update public.numbering_settings set template = $1, reset = $2, scope = $3
                where business_id = $4 and doc_type = 'invoice'`,
        [template, reset, scope, biz],
      ),
    )

  it('accepts a custom valid template', async () => {
    await expect(setTemplate('{BRANCH}/{YY}{MM}/{SEQ:4}', 'monthly', 'branch')).resolves.toBeDefined()
    await expect(setTemplate('S{SEQ:7}', 'never')).resolves.toBeDefined()
  })

  it.each([
    ['INV-{YYYY}', 'yearly', 'business'], // no SEQ
    ['INV-{SEQ}-{SEQ}', 'never', 'business'], // two SEQ
    ['INV-{SEQ:6}', 'yearly', 'business'], // yearly reset without year → duplicates
    ['INV-{YYYY}-{SEQ:6}', 'monthly', 'business'], // monthly reset without month
    ['INV-{YYYY}-{SEQ:6}', 'yearly', 'branch'], // branch scope without branch
    ['INV <script>{SEQ}', 'never', 'business'], // invalid characters
  ])('rejects unsafe template %s (%s/%s)', async (template, reset, scope) => {
    await expect(setTemplate(template, reset, scope)).rejects.toThrow(/template_valid/)
  })
})
