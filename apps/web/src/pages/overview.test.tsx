import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import i18n from '../i18n'

/** Owner overview with a mocked owner_dashboard RPC (server side: supabase/tests/owner-dashboard.test.ts). */
const api = vi.hoisted(() => ({ ownerDashboard: vi.fn() }))

vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('../app/AuthProvider', () => {
  const active = {
    business_id: 'biz',
    name_en: 'Gulf Mobiles',
    name_ar: null,
    business_status: 'active',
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
      setActiveBusiness: vi.fn(),
      refresh: vi.fn(),
    }),
  }
})
vi.mock('../data/api/services', () => ({
  unwrap: vi.fn(),
  businessService: { myPermissions: async () => ['report.sales', 'sale.view_all', 'product.read'] },
}))
vi.mock('../data/api/catalog', () => ({
  catalogService: {
    branches: async () => [{ id: 'br1', code: 'B01', name_en: 'Main', name_ar: 'الرئيسي', is_active: true }],
  },
}))
vi.mock('../data/api/sales', () => ({ salesService: { ownerDashboard: api.ownerDashboard } }))

const { OverviewPage } = await import('./overview')

const week = ['19', '20', '21', '22', '23', '24', '25'].map((d, i) => ({
  date: `2026-12-${d}`,
  invoices: i,
  total: i === 6 ? '15.000' : `${i}.000`,
}))
const dashboard = (date: string) => ({
  date,
  today: {
    invoices: 6,
    credit_notes: 1,
    net_sales: '15.000',
    vat_total: '0.714',
    discount_total: '0.500',
    on_credit: '2.000',
    average_sale: '2.500',
  },
  previous: { invoices: 5, net_sales: '10.000' },
  payments: { cash: '9.000', card: '4.000' },
  week,
  drawers: [
    {
      id: 'cs1',
      branch_id: 'br1',
      opened_by_name: 'Aisha',
      opened_at: '2026-12-25T05:00:00Z',
      closed_at: null,
      expected_cash: '29.000',
      counted_cash: null,
      variance: null,
    },
  ],
  low_stock: {
    count: 2,
    out_of_stock: 1,
    items: [
      {
        product_id: 'p1',
        variant_id: null,
        name_en: 'Charger 20W',
        name_ar: 'شاحن',
        variant_name_en: null,
        variant_name_ar: null,
        on_hand: '0.000',
        min_stock: '3.000',
      },
    ],
  },
  credit: { outstanding: '2.000', top: [{ customer_id: 'c1', name: 'Salim', balance: '2.000' }] },
  voids: [
    {
      id: 'cn1',
      invoice_number: 'CN-2026-00001',
      original_sale_id: 's1',
      amount: '1.050',
      reason: 'Wrong item',
      cashier_name: 'Aisha',
    },
  ],
})

function renderOverview() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/overview']}>
        <Routes>
          <Route path="/overview" element={<OverviewPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
afterEach(cleanup)
beforeEach(() => {
  api.ownerDashboard.mockReset()
  api.ownerDashboard.mockImplementation(async (_b: string, date: string) => dashboard(date))
})

describe('Owner overview', () => {
  it('shows the day at a glance', async () => {
    renderOverview()
    expect(await screen.findByText('+50% compared with the day before')).toBeTruthy()
    expect(screen.getByText('Charger 20W')).toBeTruthy()
    expect(screen.getByText('2 items at or below their minimum · 1 out of stock')).toBeTruthy()
    expect(screen.getByText('Salim')).toBeTruthy()
    expect(screen.getByText('CN-2026-00001')).toBeTruthy()
    expect(screen.getByText('Aisha · Wrong item')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Next day' })).toHaveProperty('disabled', true)
  })

  it('moves to the previous day and back', async () => {
    const user = userEvent.setup()
    renderOverview()
    await screen.findByText('+50% compared with the day before')
    const first = api.ownerDashboard.mock.calls[0][1] as string
    await user.click(screen.getByRole('button', { name: 'Previous day' }))
    await waitFor(() => expect(api.ownerDashboard.mock.calls.at(-1)?.[1]).not.toBe(first))
    const prev = api.ownerDashboard.mock.calls.at(-1)?.[1] as string
    expect(new Date(`${first}T00:00:00Z`).getTime() - new Date(`${prev}T00:00:00Z`).getTime()).toBe(86_400_000)
    await user.click(await screen.findByRole('button', { name: 'Back to today' }))
    await waitFor(() => expect(api.ownerDashboard.mock.calls.at(-1)?.[1]).toBe(first))
  })

  it('opens a day from the chart', async () => {
    const user = userEvent.setup()
    renderOverview()
    await screen.findByText('Last 7 days')
    const bars = screen.getAllByRole('button', { pressed: false })
    await user.click(bars[0])
    await waitFor(() => expect(api.ownerDashboard.mock.calls.at(-1)?.[1]).toBe('2026-12-19'))
  })
})
