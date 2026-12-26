import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import i18n from '../i18n'

/** Business addresses: the branded sign-in page and choosing the address in Settings. */
const auth = vi.hoisted(() => ({ hostBusiness: null as null | Record<string, unknown>, signedIn: false }))
const api = vi.hoisted(() => ({ available: vi.fn(), setSubdomain: vi.fn() }))

vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('../app/AuthProvider', () => ({
  useAuth: () => {
    const active = { business_id: 'biz', name_en: 'Bliss', name_ar: null, access: 'full', role_code: 'owner' }
    return {
      session: auth.signedIn ? { user: { id: 'u1' } } : null,
      profile: null,
      memberships: auth.signedIn ? [active] : [],
      membershipsLoaded: true,
      active: auth.signedIn ? active : null,
      hostBusiness: auth.hostBusiness,
      signOut: vi.fn(),
    }
  },
}))
vi.mock('../data/api/services', () => ({
  unwrap: vi.fn(),
  authService: { signIn: vi.fn() },
  businessService: { myPermissions: async () => ['business.settings'] },
}))
const profile = {
  id: 'biz',
  name_en: 'Bliss Perfumes',
  name_ar: null,
  legal_name: null,
  cr_number: null,
  vat_registered: false,
  vat_number: null,
  mobile: '+96891234567',
  email: 'shop@example.test',
  address: {},
  timezone: 'Asia/Muscat',
  currency: 'OMR',
  settings: {},
  subdomain: null as string | null,
}
vi.mock('../data/api/sales', () => ({
  salesService: {
    business: async () => profile,
    numbering: async () => [],
    subdomainAvailable: api.available,
    setSubdomain: api.setSubdomain,
    logoDataUrl: async () => null,
  },
}))
vi.mock('../data/api/catalog', () => ({ catalogService: { branches: async () => [] } }))
vi.mock('../data/api/purchasing', () => ({ purchasingService: {} }))

const { LoginPage } = await import('./auth')
const { SettingsPage } = await import('./settings')

const renderWith = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
afterEach(cleanup)
beforeEach(() => {
  vi.clearAllMocks()
  auth.hostBusiness = null
  auth.signedIn = false
  profile.subdomain = null
})

describe('business address', () => {
  it("the sign-in page on bliss.pocketacc.app shows the shop's name", async () => {
    auth.hostBusiness = { id: 'biz', name_en: 'Bliss', name_ar: 'بليس', logo_path: null }
    renderWith(<LoginPage />)
    expect(screen.getByText('Bliss')).toBeInTheDocument()
    expect(screen.getByText('Sign in to Bliss on PocketAcc')).toBeInTheDocument()
  })

  it('the generic sign-in page keeps the PocketAcc brand', () => {
    renderWith(<LoginPage />)
    expect(screen.queryByText(/Sign in to .* on PocketAcc/)).not.toBeInTheDocument()
  })

  it('the owner checks and saves an address in Settings', async () => {
    auth.signedIn = true
    api.available.mockImplementation(async (_b: string, s: string) => (s === 'bliss' ? 'ok' : 'taken'))
    api.setSubdomain.mockResolvedValue('bliss')
    const user = userEvent.setup()
    renderWith(<SettingsPage />)

    const input = await screen.findByLabelText('Address')
    // Suggested from the business name.
    expect(input).toHaveValue('bliss-perfumes')
    expect(await screen.findByText('Already used by another business')).toBeInTheDocument()

    await user.clear(input)
    await user.type(input, 'Bliss!')
    expect(input).toHaveValue('bliss')
    expect(await screen.findByText('Available')).toBeInTheDocument()
    const card = input.closest('form')!
    // The address is permanent, so saving asks first.
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false)
    await user.click(within(card).getByRole('button', { name: 'Save' }))
    expect(confirm).toHaveBeenCalledWith('Use bliss.pocketacc.app as your address? It cannot be changed later.')
    expect(api.setSubdomain).not.toHaveBeenCalled()
    confirm.mockReturnValueOnce(true)
    await user.click(within(card).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.setSubdomain).toHaveBeenCalledWith('biz', 'bliss'))
    expect(await screen.findByText('Saved. Your address is bliss.pocketacc.app')).toBeInTheDocument()
  })

  it('once set, the address is shown but cannot be changed by the owner', async () => {
    auth.signedIn = true
    profile.subdomain = 'bliss'
    renderWith(<SettingsPage />)
    expect(await screen.findByText('bliss.pocketacc.app')).toBeInTheDocument()
    expect(screen.getByText(/Your address is permanent/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'hello@pocketacc.app' })).toHaveAttribute('href', 'mailto:hello@pocketacc.app')
    expect(screen.queryByLabelText('Address')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Remove address' })).not.toBeInTheDocument()
  })
})
