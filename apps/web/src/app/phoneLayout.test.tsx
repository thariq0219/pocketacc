import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'

/** On a phone: a bottom bar with the everyday screens, everything else under More. */
const state = vi.hoisted(() => ({ phone: true, edition: 'simple' }))
vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('./AuthProvider', () => ({
  useAuth: () => ({
    active: {
      business_id: 'b1',
      name_en: 'Bliss',
      name_ar: null,
      access: 'full',
      business_status: 'active',
      edition: state.edition,
      role_code: 'owner',
    },
    memberships: [{}, {}],
    profile: { is_platform_admin: false },
    signOut: vi.fn(),
  }),
}))
vi.mock('./business', () => ({
  usePermissions: () => ({
    data: ['sale.daily_totals', 'purchase.write', 'report.financial', 'supplier.write', 'user.manage', 'business.settings'],
  }),
  useBusinessLogo: () => ({ logo: null }),
}))
vi.mock('../components/SubscriptionBanner', () => ({ SubscriptionBanner: () => null }))
vi.mock('../components/ScreenLock', () => ({ ScreenLockButton: () => null }))
vi.mock('../components/OfflineSync', () => ({ SyncBadge: () => null }))

const { AppLayout } = await import('./layouts')
const show = () =>
  render(
    <MemoryRouter initialEntries={['/']}>
      <AppLayout>
        <p>page</p>
      </AppLayout>
    </MemoryRouter>,
  )

beforeAll(async () => {
  await i18n.changeLanguage('en')
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: state.phone && q.includes('max-width'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
})
afterEach(cleanup)

describe('phone layout', () => {
  it('Simple accounts: four tabs and More; the rest and account options in More', async () => {
    show()
    const nav = screen.getByRole('navigation', { name: 'Main' })
    expect(
      within(nav)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual(['Dashboard', 'Daily sales', 'Expenses', 'Reports'])
    expect(screen.queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument()

    await userEvent.click(within(nav).getByRole('button', { name: 'More' }))
    const more = screen.getByRole('dialog')
    expect(
      within(more)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual(['Suppliers', 'Staff', 'Settings', 'Switch business', 'Help'])
    expect(within(more).getByRole('link', { name: 'Help' })).toHaveAttribute('href', 'https://pocketacc.app/guide')
    expect(within(more).getByRole('button', { name: 'Sign out' })).toBeInTheDocument()
  })

  it('larger screens keep the full menu along the top', () => {
    state.phone = false
    show()
    const nav = screen.getByRole('navigation', { name: 'Main' })
    expect(within(nav).getAllByRole('link')).toHaveLength(7)
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument()
    state.phone = true
  })
})
