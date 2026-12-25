import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import i18n from '../i18n'

/** Traditional sales invoice window with mocked services. */
const api = vi.hoisted(() => ({ createSale: vi.fn(), openSession: vi.fn() }))

vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('../app/AuthProvider', () => {
  const active = {
    business_id: 'biz',
    name_en: 'Gulf Mobiles',
    name_ar: null,
    business_status: 'active',
    role_code: 'manager',
    branch_ids: null,
    access: 'full',
  }
  return {
    useAuth: () => ({
      session: { user: { id: 'u1' } },
      profile: { id: 'u1', full_name: 'Staff', is_platform_admin: false },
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
  businessService: { myPermissions: async () => ['product.read', 'sale.create', 'sale.view_all', 'customer.write'] },
}))
const detail = {
  id: 'p1',
  sku: 'CBL',
  name_en: 'Cable',
  name_ar: null,
  unit_id: 'pcs',
  selling_price: '2.100',
  price_includes_vat: true,
  tax_code: 'STD',
  purchase_price: null,
  has_variants: false,
  variants: [],
  stock: [],
}
vi.mock('../data/api/catalog', () => ({
  catalogService: {
    units: async () => [{ id: 'pcs', code: 'pcs', name_en: 'Piece', name_ar: null, allows_decimal: false, is_active: true }],
    branches: async () => [{ id: 'br1', code: 'B01', name_en: 'Warehouse', name_ar: null, is_active: true }],
    taxes: async () => [{ code: 'STD', kind: 'standard', name_en: 'Standard', name_ar: null, rate: '5', is_default: true }],
    search: async () => ({ total: 0, items: [] }),
    lookup: async (_b: string, code: string) => (code === 'CBL' ? { product_id: 'p1', variant_id: null } : null),
    get: async () => detail,
  },
}))
vi.mock('../data/api/sales', () => ({
  salesService: {
    business: async () => ({
      id: 'biz',
      name_en: 'Gulf Mobiles',
      vat_registered: true,
      settings: { require_cash_session: true },
    }),
    openSession: api.openSession,
    createSale: api.createSale,
    customers: async () => [],
  },
}))

const { SalesInvoicePage } = await import('./invoice')

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/invoice/new']}>
        <Routes>
          <Route path="/invoice/new" element={<SalesInvoicePage />} />
          <Route path="/sales/:id" element={<div>sale detail page</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeAll(async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  await i18n.changeLanguage('en')
})
afterEach(cleanup)
beforeEach(() => {
  api.createSale.mockReset()
  api.openSession.mockReset()
  api.openSession.mockResolvedValue(null)
})

async function addCable(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByRole('combobox'), 'CBL{Enter}')
  await screen.findByText('Cable')
}

describe('Sales invoice window', () => {
  it('defaults to credit, which needs a customer', async () => {
    const user = userEvent.setup()
    renderPage()
    await addCable(user)
    expect(screen.getByRole('radio', { name: 'On credit' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText('Choose a customer to leave a balance on credit.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save invoice' })).toBeDisabled()
  })

  it('cash needs an open drawer', async () => {
    const user = userEvent.setup()
    renderPage()
    await addCable(user)
    await user.click(screen.getByRole('radio', { name: 'Cash' }))
    expect(await screen.findByText(/Open the cash drawer/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save invoice' })).toBeDisabled()
  })

  it('saves a bank-transfer invoice for the full amount and opens it', async () => {
    api.createSale.mockResolvedValue({ id: 's9', invoice_number: 'INV-1', grand_total: '2.100', change: '0', replayed: false })
    const user = userEvent.setup()
    renderPage()
    await addCable(user)
    await user.click(screen.getByRole('radio', { name: 'Bank transfer' }))
    await user.type(screen.getByLabelText(/Approval code/), 'TRX-55')
    const save = screen.getByRole('button', { name: 'Save invoice' })
    await waitFor(() => expect(save).toBeEnabled())
    await user.click(save)
    await waitFor(() => expect(api.createSale).toHaveBeenCalledTimes(1))
    expect(api.createSale.mock.calls[0][0]).toMatchObject({
      branch_id: 'br1',
      expected_total: '2.100',
      customer_id: null,
      lines: [{ product_id: 'p1', quantity: '1' }],
      payments: [{ method: 'bank_transfer', amount: '2.100', reference: 'TRX-55' }],
    })
    expect(await screen.findByText('sale detail page')).toBeInTheDocument()
  })
})
