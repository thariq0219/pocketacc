import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'

/** Platform admin: setting and changing a business's address. */
const api = vi.hoisted(() => ({
  list: vi.fn(),
  setSubdomain: vi.fn(),
  activate: vi.fn(),
  overview: vi.fn(),
  setLimits: vi.fn(),
  extendTrial: vi.fn(),
  createBusiness: vi.fn(),
}))

vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('../app/AuthProvider', () => ({ useAuth: () => ({ refresh: vi.fn(), profile: { is_platform_admin: true } }) }))
vi.mock('../app/layouts', () => ({ AppLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('../data/api/services', () => ({
  adminService: {
    listBusinesses: api.list,
    overview: api.overview,
    activate: api.activate,
    setLimits: api.setLimits,
    extendTrial: api.extendTrial,
    createBusiness: api.createBusiness,
  },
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
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
})
afterEach(cleanup)
beforeEach(() => {
  vi.restoreAllMocks()
  api.list.mockReset()
  api.setSubdomain.mockReset()
  api.activate.mockReset()
  api.overview.mockReset().mockResolvedValue([])
  api.setLimits.mockReset()
  api.extendTrial.mockReset()
  api.createBusiness.mockReset()
})

const day = 86_400_000
const sub = (over: Record<string, unknown> = {}) => ({
  business_id: 'b1',
  plan_code: 'trial',
  plan_name: 'Trial',
  subscription_status: 'trial',
  state: 'trial',
  price: '0.000',
  starts_at: new Date(Date.now() - 10 * day).toISOString(),
  ends_at: new Date(Date.now() + 4 * day - 60_000).toISOString(),
  grace_days: 0,
  max_users: 5,
  max_branches: 1,
  max_devices: 2,
  users_used: 2,
  branches_used: 1,
  devices_used: 0,
  last_activity: null,
  ...over,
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

describe('admin: subscriptions', () => {
  it('shows plan, days left and usage, counts it as ending soon, and lists it under Needs renewal', async () => {
    api.list.mockResolvedValue([row('bliss', 'trial'), { ...row('other', 'active'), id: 'b2', name_en: 'Other' }])
    api.overview.mockResolvedValue([
      sub(),
      sub({
        business_id: 'b2',
        state: 'active',
        subscription_status: 'active',
        ends_at: new Date(Date.now() + 90 * day).toISOString(),
      }),
    ])
    render(<AdminBusinessesPage />, { wrapper: MemoryRouter })
    expect(await screen.findByText(/Trial · Trial · ends .* · 4 days left/)).toBeInTheDocument()
    expect(screen.getAllByText(/Users 2\/5 · Branches 1\/1 · Devices 0\/2 · no activity yet/)).toHaveLength(2)
    expect(screen.getByText('Ending within 14 days: 1')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: 'Needs renewal' }))
    await waitFor(() => expect(screen.queryByText('Other')).not.toBeInTheDocument())
    expect(screen.getByText('Bliss')).toBeInTheDocument()
  })

  it('extends a trial and offers the owner email', async () => {
    api.list.mockResolvedValue([row('bliss', 'trial')])
    api.overview.mockResolvedValue([sub()])
    api.extendTrial.mockResolvedValue('2027-02-01T10:00:00Z')
    vi.spyOn(window, 'prompt').mockReturnValue('14')
    render(<AdminBusinessesPage />, { wrapper: MemoryRouter })
    await userEvent.click(await screen.findByRole('button', { name: 'Extend trial' }))
    await waitFor(() => expect(api.extendTrial).toHaveBeenCalledWith('b1', 14))
    const mail = await screen.findByRole('link', { name: /Email the owner/ })
    expect(decodeURIComponent(mail.getAttribute('href')!)).toContain('More trial time for Bliss')
  })

  it('changes limits, checking them first', async () => {
    api.list.mockResolvedValue([row('bliss', 'active')])
    api.overview.mockResolvedValue([sub({ state: 'active', subscription_status: 'active' })])
    api.setLimits.mockResolvedValue(undefined)
    render(<AdminBusinessesPage />, { wrapper: MemoryRouter })
    expect(screen.queryByRole('button', { name: 'Extend trial' })).not.toBeInTheDocument()
    await userEvent.click(await screen.findByRole('button', { name: 'Limits' }))
    const users = screen.getByLabelText('Users')
    await userEvent.clear(users)
    await userEvent.type(users, '0')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText(/Limits are whole numbers/)).toBeInTheDocument()
    await userEvent.clear(users)
    await userEvent.type(users, '10')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.setLimits).toHaveBeenCalledWith('b1', 10, 1, 2))
  })

  it('asks again before lowering a limit', async () => {
    api.list.mockResolvedValue([row('bliss', 'active')])
    api.overview.mockResolvedValue([sub({ state: 'active', subscription_status: 'active' })])
    api.setLimits.mockResolvedValue(undefined)
    render(<AdminBusinessesPage />, { wrapper: MemoryRouter })
    await userEvent.click(await screen.findByRole('button', { name: 'Limits' }))
    const devices = screen.getByLabelText('Devices (tills)')
    await userEvent.clear(devices)
    await userEvent.type(devices, '1')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('You are lowering a limit:')).toBeInTheDocument()
    expect(api.setLimits).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Yes, lower it' }))
    await waitFor(() => expect(api.setLimits).toHaveBeenCalledWith('b1', 5, 1, 1))
  })
})

describe('admin: register a business for a customer', () => {
  it('creates it and shows the one-time owner invitation link with an email', async () => {
    api.list.mockResolvedValue([])
    api.createBusiness.mockResolvedValue({ id: 'b9', token: 'abc123' })
    render(<AdminBusinessesPage />, { wrapper: MemoryRouter })
    await userEvent.click(await screen.findByRole('button', { name: 'Register a business' }))
    await userEvent.type(screen.getByLabelText('Business name (English)'), 'Muscat Corner')
    await userEvent.type(screen.getByLabelText('Owner name'), 'Salim')
    await userEvent.type(screen.getByLabelText('Owner mobile'), '91234567')
    await userEvent.type(screen.getByLabelText('Owner email'), 'Salim@Example.test')
    await userEvent.type(screen.getByLabelText(/Business address/), 'Muscat-Corner')
    await userEvent.selectOptions(screen.getByLabelText('Edition'), 'simple')
    await userEvent.click(screen.getByRole('button', { name: 'Register' }))
    await waitFor(() =>
      expect(api.createBusiness).toHaveBeenCalledWith({
        name_en: 'Muscat Corner',
        owner_name: 'Salim',
        mobile: '+96891234567',
        email: 'salim@example.test',
        subdomain: 'muscat-corner',
        edition: 'simple',
      }),
    )
    expect(await screen.findByText('https://app.pocketacc.app/invite?token=abc123')).toBeInTheDocument()
    const mail = screen.getByRole('link', { name: /Email the owner \(salim@example.test\)/ })
    expect(decodeURIComponent(mail.getAttribute('href')!)).toContain('https://app.pocketacc.app/invite?token=abc123')
  })

  it('checks the email before calling the server', async () => {
    api.list.mockResolvedValue([])
    render(<AdminBusinessesPage />, { wrapper: MemoryRouter })
    await userEvent.click(await screen.findByRole('button', { name: 'Register a business' }))
    await userEvent.type(screen.getByLabelText('Business name (English)'), 'Muscat Corner')
    await userEvent.type(screen.getByLabelText('Owner name'), 'Salim')
    await userEvent.type(screen.getByLabelText('Owner mobile'), '91234567')
    await userEvent.type(screen.getByLabelText('Owner email'), 'nope')
    await userEvent.click(screen.getByRole('button', { name: 'Register' }))
    expect(await screen.findByText('Enter a valid email address.')).toBeInTheDocument()
    expect(api.createBusiness).not.toHaveBeenCalled()
  })
})
