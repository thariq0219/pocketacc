import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'

/** Platform admin: setting and changing a business's address. */
const api = vi.hoisted(() => ({ list: vi.fn(), setSubdomain: vi.fn(), activate: vi.fn() }))

vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('../app/AuthProvider', () => ({ useAuth: () => ({ refresh: vi.fn(), profile: { is_platform_admin: true } }) }))
vi.mock('../app/layouts', () => ({ AppLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('../data/api/services', () => ({
  adminService: { listBusinesses: api.list, userLimits: async () => [], activate: api.activate },
}))
vi.mock('../data/api/sales', () => ({ salesService: { setSubdomain: api.setSubdomain } }))

const { AdminBusinessesPage } = await import('./admin')

const row = (subdomain: string | null, status = 'pending_approval') => ({
  id: 'b1',
  name_en: 'Bliss',
  name_ar: null,
  owner_name: 'Owner',
  mobile: '+96890000000',
  email: 'shop@example.test',
  business_type: 'retail',
  status,
  created_at: '2026-12-01T00:00:00Z',
  cr_number: null,
  subdomain,
})

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
afterEach(cleanup)
beforeEach(() => {
  vi.restoreAllMocks()
  api.list.mockReset()
  api.setSubdomain.mockReset()
  api.activate.mockReset()
})

describe('admin: business address', () => {
  it('sets a first address', async () => {
    api.list.mockResolvedValue([row(null)])
    api.setSubdomain.mockResolvedValue('bliss')
    vi.spyOn(window, 'prompt').mockReturnValue(' Bliss ')
    const confirm = vi.spyOn(window, 'confirm')
    render(<AdminBusinessesPage />, { wrapper: MemoryRouter })
    expect(await screen.findByText(/none yet/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Set address' }))
    await waitFor(() => expect(api.setSubdomain).toHaveBeenCalledWith('b1', 'bliss'))
    expect(confirm).not.toHaveBeenCalled()
  })

  it('changing an address warns that devices move, and can be cancelled', async () => {
    api.list.mockResolvedValue([row('bliss')])
    vi.spyOn(window, 'prompt').mockReturnValue('bliss-oman')
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    render(<AdminBusinessesPage />, { wrapper: MemoryRouter })
    expect(await screen.findByText('bliss.pocketacc.app')).toBeInTheDocument()
    const change = screen.getByRole('button', { name: 'Change address' })

    await userEvent.click(change)
    expect(confirm.mock.calls[0][0]).toMatch(/from bliss\.pocketacc\.app to bliss-oman\.pocketacc\.app\? Every device/)
    expect(api.setSubdomain).not.toHaveBeenCalled()

    await userEvent.click(change)
    await waitFor(() => expect(api.setSubdomain).toHaveBeenCalledWith('b1', 'bliss-oman'))
  })

  it('rejects an invalid name before calling the server', async () => {
    api.list.mockResolvedValue([row(null)])
    vi.spyOn(window, 'prompt').mockReturnValue('a--b')
    render(<AdminBusinessesPage />, { wrapper: MemoryRouter })
    await userEvent.click(await screen.findByRole('button', { name: 'Set address' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(api.setSubdomain).not.toHaveBeenCalled()
  })
})

describe('admin: activation', () => {
  it('activates a trial for a year and prepares the owner email', async () => {
    api.list.mockResolvedValue([row('bliss', 'trial')])
    api.activate.mockResolvedValue('2027-12-26T10:00:00Z')
    vi.spyOn(window, 'prompt').mockReturnValue('365')
    render(<AdminBusinessesPage />, { wrapper: MemoryRouter })
    await userEvent.click(await screen.findByRole('button', { name: 'Activate' }))
    await waitFor(() => expect(api.activate).toHaveBeenCalledWith('b1', 365))
    const mail = await screen.findByRole('link', { name: /Email the owner/ })
    const href = decodeURIComponent(mail.getAttribute('href')!)
    expect(href).toMatch(/^mailto:shop@example.test\?subject=Your business Bliss is active on PocketAcc/)
    expect(href).toContain('https://bliss.pocketacc.app')
  })
})
