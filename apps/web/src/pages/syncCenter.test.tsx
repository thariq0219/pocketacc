import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import i18n from '../i18n'

const perms = vi.hoisted(() => ({ list: ['sale.create', 'device.manage'] }))
const api = vi.hoisted(() => ({ createSale: vi.fn(), revoke: vi.fn(), list: vi.fn() }))

vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('../app/AuthProvider', () => {
  const active = {
    business_id: 'biz',
    name_en: 'Gulf Mobiles',
    name_ar: null,
    business_status: 'trial',
    role_code: 'owner',
    branch_ids: null,
    access: 'full',
  }
  return {
    useAuth: () => ({
      session: { user: { id: 'u1' } },
      profile: { id: 'u1', full_name: 'Owner', is_platform_admin: false },
      memberships: [active],
      membershipsLoaded: true,
      active,
      signOut: vi.fn(),
    }),
  }
})
vi.mock('../data/api/services', () => ({
  unwrap: vi.fn(),
  businessService: {
    myPermissions: async () => perms.list,
    currentSubscription: async () => ({ status: 'trial', ends_at: '2027-01-10T00:00:00Z', grace_days: 0, max_devices: 1 }),
  },
}))
vi.mock('../data/api/catalog', () => ({
  catalogService: { branches: async () => [{ id: 'br1', code: 'B01', name_en: 'Main', name_ar: null, is_active: true }] },
}))
vi.mock('../data/api/purchasing', () => ({ purchasingService: {} }))
vi.mock('../data/api/sales', () => ({ salesService: { createSale: api.createSale, business: async () => ({}) } }))
vi.mock('../data/api/devices', () => ({ deviceService: { list: api.list, revoke: api.revoke, snapshot: vi.fn() } }))

const { SyncCenterPage } = await import('./syncCenter')
const { db } = await import('../lib/offline/db')
const { queueOfflineSale } = await import('../lib/offline/sync')

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <SyncCenterPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
afterEach(cleanup)
beforeEach(async () => {
  vi.clearAllMocks()
  await Promise.all([db.items.clear(), db.customers.clear(), db.meta.clear(), db.outbox.clear()])
  await db.meta.put({
    key: 'device:biz:br1',
    value: {
      id: 'dev1',
      code: 'D01',
      business_id: 'biz',
      branch_id: 'br1',
      status: 'active',
      offline_max_hours: 168,
      numbers: ['INV-1', 'INV-2', 'INV-3'],
      last_online_at: new Date().toISOString(),
    },
  })
  api.list.mockResolvedValue([
    {
      id: 'dev1',
      branch_id: 'br1',
      device_code: 'D01',
      label: 'Chrome on Android',
      status: 'active',
      offline_max_hours: 168,
      last_seen_at: '2026-12-26T08:00:00Z',
      revoked_at: null,
      created_at: '2026-12-20T08:00:00Z',
    },
  ])
})

const input = (id: string) => ({
  id,
  idempotency_key: `k-${id}`,
  business_id: 'biz',
  branch_id: 'br1',
  lines: [{ product_id: 'p1', variant_id: null, quantity: '1' }],
  payments: [{ method: 'cash' as const, amount: '1.500' }],
})

describe('Sync center', () => {
  it('lists offline sales, syncs them and retries one that needs attention', async () => {
    await queueOfflineSale(input('s1'), { grand_total: '1.500', change: '0', user_id: 'u1' })
    await queueOfflineSale(input('s2'), { grand_total: '2.000', change: '0', user_id: 'u1' })
    await queueOfflineSale(input('s3'), { grand_total: '3.000', change: '0', user_id: 'someone-else' })
    api.createSale
      .mockResolvedValueOnce({ id: 's1', invoice_number: 'INV-1', grand_total: '1.500', change: '0', flags: ['price_differs'] })
      .mockRejectedValueOnce({ message: 'app_error:invalid_invoice_number' })
    const user = userEvent.setup()
    renderPage()

    expect(await screen.findByText('INV-1')).toBeInTheDocument()
    expect(screen.getByText(/0 invoice numbers left/)).toBeInTheDocument()
    expect(screen.getByText(/Made by another user/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Sync now' }))
    expect(await screen.findByText('Synced 1, waiting 0, need attention 1.')).toBeInTheDocument()
    expect(await screen.findByText('Price differs from the current catalog')).toBeInTheDocument()
    expect(screen.getByText('The offline invoice number was not reserved for this device.')).toBeInTheDocument()
    expect(screen.getByText('1 need attention', { exact: false })).toBeInTheDocument()

    const row = screen.getByText('INV-2').closest('tr')!
    api.createSale.mockResolvedValueOnce({ id: 's2', invoice_number: 'INV-2', grand_total: '2.000', change: '0' })
    await user.click(within(row).getByRole('button', { name: 'Retry' }))
    await waitFor(async () => expect((await db.outbox.get('s2'))?.state).toBe('pending'))
    await user.click(screen.getByRole('button', { name: 'Sync now' }))
    await waitFor(async () => expect((await db.outbox.get('s2'))?.state).toBe('synced'))
  })

  it('owners see registered devices and can revoke one', async () => {
    api.revoke.mockResolvedValue(undefined)
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    renderPage()
    expect(await screen.findByText('Chrome on Android')).toBeInTheDocument()
    expect(screen.getByText('No offline sales on this device.')).toBeInTheDocument()
    // One device of one allowed: the owner is told how to add another.
    expect(await screen.findByText(/Devices in use: 1 of 1/)).toBeInTheDocument()
    expect(screen.getByText(/revoke one you no longer use to add another/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Revoke' }))
    await waitFor(() => expect(api.revoke).toHaveBeenCalledWith('dev1'))
  })
})
