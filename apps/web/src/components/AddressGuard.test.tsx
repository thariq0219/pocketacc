import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { db, type OutboxEntry } from '../lib/offline/db'

/** Each business stays on its own address; offline sales are sent before any move. */
const state = vi.hoisted(() => ({
  appHost: false,
  sub: null as string | null,
  movedTo: null as string | null,
  hostBusiness: null as null | { id: string; name_en: string; name_ar: string | null; logo_path: null },
  active: null as null | { business_id: string; subdomain: string | null },
  memberIds: ['b1'],
}))
const fns = vi.hoisted(() => ({ leaveTo: vi.fn(), signOut: vi.fn(async () => undefined), sync: vi.fn() }))

vi.mock('../app/AuthProvider', () => ({
  useAuth: () => ({
    session: { user: { id: 'u1' } },
    profile: { is_platform_admin: false },
    memberships: state.memberIds.map((id) => ({ business_id: id })),
    membershipsLoaded: true,
    active: state.active,
    hostBusiness: state.hostBusiness,
    movedTo: state.movedTo,
    signOut: fns.signOut,
  }),
}))
vi.mock('../lib/offline/sync', () => ({ syncOutbox: fns.sync }))
vi.mock('../lib/tenantHost', async (orig) => ({
  ...(await orig<typeof import('../lib/tenantHost')>()),
  isAppHost: () => state.appHost,
  hostSubdomain: () => state.sub,
  leaveTo: fns.leaveTo,
}))

const { AddressGuard } = await import('./AddressGuard')

const show = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <AddressGuard>
        <p>the page</p>
      </AddressGuard>
    </MemoryRouter>,
  )

const unsent = (id: string, state: OutboxEntry['state']) =>
  ({
    id,
    business_id: 'b1',
    branch_id: 'br',
    user_id: 'u1',
    invoice_number: 'D1-1',
    grand_total: '1.000',
    created_at: '2026-12-26T10:00:00Z',
    payload: {},
    state,
    attempts: 1,
    next_attempt_at: 0,
    last_error: null,
    synced_at: null,
    result: null,
  }) as unknown as OutboxEntry

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
afterEach(cleanup)
beforeEach(async () => {
  vi.clearAllMocks()
  fns.sync.mockResolvedValue({ synced: 0, failed: 0, attention: 0 })
  Object.assign(state, { appHost: false, sub: null, movedTo: null, hostBusiness: null, active: null, memberIds: ['b1'] })
  await db.outbox.clear()
})

describe('address guard', () => {
  it('app.pocketacc.app sends a business with its own address there, after syncing', async () => {
    state.appHost = true
    state.active = { business_id: 'b1', subdomain: 'bliss' }
    show('/pos')
    expect(screen.getByText('Opening bliss.pocketacc.app…')).toBeInTheDocument()
    await waitFor(() => expect(fns.leaveTo).toHaveBeenCalledWith('https://bliss.pocketacc.app/pos'))
    expect(fns.sync).toHaveBeenCalledWith('b1', 'u1')
    expect(fns.signOut).not.toHaveBeenCalled()
    expect(screen.queryByText('the page')).not.toBeInTheDocument()
  })

  it('an old address waits for unsent sales, then signs out and moves', async () => {
    state.sub = 'bliss'
    state.movedTo = 'bliss-oman'
    state.active = { business_id: 'b1', subdomain: 'bliss-oman' }
    await db.outbox.bulkAdd([unsent('s1', 'failed'), unsent('s2', 'synced')])
    show('/pos')
    expect(await screen.findByText(/not yet sent: 1\. This business now opens at bliss-oman\.pocketacc\.app/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open the sync center' })).toBeInTheDocument()
    expect(screen.queryByText('the page')).not.toBeInTheDocument()
    expect(fns.leaveTo).not.toHaveBeenCalled()

    // The sale gets through; when the connection returns the page moves.
    await db.outbox.update('s1', { state: 'synced' })
    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    await waitFor(() => expect(fns.leaveTo).toHaveBeenCalledWith('https://bliss-oman.pocketacc.app/pos'))
    expect(fns.signOut).toHaveBeenCalledTimes(1)
  })

  it('the sync center stays usable while sales wait', async () => {
    state.sub = 'bliss'
    state.movedTo = 'bliss-oman'
    state.active = { business_id: 'b1', subdomain: 'bliss-oman' }
    await db.outbox.add(unsent('s1', 'requires_attention'))
    show('/sync')
    expect(await screen.findByText('Sales waiting to be sent')).toBeInTheDocument()
    expect(screen.getByText('the page')).toBeInTheDocument()
  })

  it("someone else's business address shows a message, not the app", () => {
    state.sub = 'bliss'
    state.hostBusiness = { id: 'b2', name_en: 'Bliss', name_ar: null, logo_path: null }
    state.active = { business_id: 'b1', subdomain: null }
    show('/pos')
    expect(screen.getByText(/Your account is not part of Bliss/)).toBeInTheDocument()
    expect(screen.queryByText('the page')).not.toBeInTheDocument()
  })

  it('stays put when the business is at its own address', () => {
    state.sub = 'bliss'
    state.hostBusiness = { id: 'b1', name_en: 'Bliss', name_ar: null, logo_path: null }
    state.active = { business_id: 'b1', subdomain: 'bliss' }
    show('/pos')
    expect(screen.getByText('the page')).toBeInTheDocument()
    expect(fns.leaveTo).not.toHaveBeenCalled()
  })
})
