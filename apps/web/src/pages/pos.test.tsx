import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import i18n from '../i18n'

/**
 * POS flow with mocked services: scan → cart → cash payment with change → receipt.
 * The database tests cover the server side of the same flow (supabase/tests/sales.test.ts).
 */
const perms = vi.hoisted(() => ({ list: ['product.read', 'sale.create', 'sale.view_own', 'customer.write'] }))
const api = vi.hoisted(() => ({
  createSale: vi.fn(),
  openSession: vi.fn(),
}))

vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('../app/AuthProvider', () => {
  const active = {
    business_id: 'biz',
    name_en: 'Gulf Mobiles',
    name_ar: null,
    business_status: 'trial',
    role_code: 'cashier',
    branch_ids: null,
    access: 'full',
  }
  return {
    useAuth: () => ({
      session: { user: { id: 'u1' } },
      profile: { id: 'u1', full_name: 'Cashier', is_platform_admin: false },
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
  businessService: { myPermissions: async () => perms.list },
}))

const detail = {
  id: 'p1',
  sku: 'CHG-20W',
  name_en: 'Charger 20W',
  name_ar: 'شاحن',
  unit_id: 'pcs',
  selling_price: '1.050',
  price_includes_vat: true,
  tax_code: 'STD',
  purchase_price: null,
  has_variants: false,
  variants: [],
  stock: [],
}
vi.mock('../data/api/catalog', () => ({
  catalogService: {
    units: async () => [{ id: 'pcs', code: 'pcs', name_en: 'Piece', name_ar: 'قطعة', allows_decimal: false, is_active: true }],
    branches: async () => [{ id: 'br1', code: 'B01', name_en: 'Main', name_ar: 'الرئيسي', is_active: true }],
    taxes: async () => [{ code: 'STD', kind: 'standard', name_en: 'Standard', name_ar: null, rate: '5', is_default: true }],
    search: async () => ({ total: 0, items: [] }),
    lookup: async (_b: string, code: string) =>
      code === '6291041500213'
        ? { product_id: 'p1', variant_id: null }
        : code === 'RCH'
          ? { product_id: 'p2', variant_id: null }
          : null,
    get: async (id: string) =>
      id === 'p2'
        ? { ...detail, id: 'p2', sku: 'RCH', name_en: 'Recharge card', name_ar: null, selling_price: '0.000', open_price: true }
        : detail,
  },
}))
vi.mock('../data/api/purchasing', () => ({ purchasingService: { suppliers: async () => [] } }))

const business = {
  id: 'biz',
  name_en: 'Gulf Mobiles',
  name_ar: 'الخليج',
  legal_name: null,
  cr_number: '1234567',
  vat_registered: true,
  vat_number: 'OM1100223344',
  mobile: '+96891234567',
  email: 'shop@example.test',
  address: { city: 'Muscat' },
  timezone: 'Asia/Muscat',
  currency: 'OMR',
  settings: { require_cash_session: true },
}
vi.mock('../data/api/sales', () => ({
  salesService: {
    business: async () => business,
    openSession: api.openSession,
    createSale: api.createSale,
    customers: async () => [],
    sale: async () => ({
      header: {
        id: 's1',
        branch_id: 'br1',
        doc_type: 'invoice',
        invoice_number: 'INV-2026-000001',
        customer_snapshot: null,
        status: 'finalized',
        subtotal: '1.050',
        discount_total: '0.000',
        taxable_total: '1.000',
        vat_total: '0.050',
        rounding_adjustment: '0.000',
        grand_total: '1.050',
        amount_paid: '1.050',
        balance_due: '0.000',
        created_at: '2026-12-25T10:00:00Z',
      },
      items: [
        {
          id: 'i1',
          line_no: 1,
          sku: 'CHG-20W',
          name_en: 'Charger 20W',
          name_ar: 'شاحن',
          quantity: '1.000',
          unit_price: '1.050',
          line_discount: '0.000',
          invoice_discount: '0.000',
          tax_rate: '5.000',
          line_net: '1.000',
          line_vat: '0.050',
          line_total: '1.050',
        },
      ],
      payments: [{ id: 'pay', method: 'cash', amount: '1.050', tendered: '2.000', change_given: '0.950' }],
      creditNote: null,
      original: null,
    }),
  },
}))

const { PosPage } = await import('./pos')

const session = {
  id: 'cs1',
  business_id: 'biz',
  branch_id: 'br1',
  opened_by: 'u1',
  opened_at: '2026-12-25T08:00:00Z',
  opening_float: '20.000',
  closed_at: null,
  counted_cash: null,
  expected_cash: null,
  variance: null,
  notes: null,
}

function renderPos() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/pos']}>
        <Routes>
          <Route path="/pos" element={<PosPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function scanCharger(user: ReturnType<typeof userEvent.setup>) {
  const box = await screen.findByRole('combobox')
  await user.type(box, '6291041500213{Enter}')
  await screen.findByText('Charger 20W')
}

beforeAll(async () => {
  // jsdom has no <dialog> modal support.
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
  localStorage.clear()
})

describe('POS', () => {
  it('scans an item, takes cash with change and shows the receipt', async () => {
    api.openSession.mockResolvedValue(session)
    api.createSale.mockResolvedValue({
      id: 's1',
      invoice_number: 'INV-2026-000001',
      grand_total: '1.050',
      change: '0.950',
      replayed: false,
    })
    const user = userEvent.setup()
    renderPos()
    await scanCharger(user)

    const charge = await screen.findByRole('button', { name: /^Charge/ })
    await waitFor(() => expect(charge).toBeEnabled())
    expect(charge).toHaveTextContent('1.050')
    await user.click(charge)

    const dialog = await screen.findByRole('dialog', { name: 'Payment' })
    const tendered = within(dialog).getByLabelText('Cash received')
    await user.clear(tendered)
    await user.type(tendered, '2')
    expect(within(dialog).getByText('Change')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Complete sale' }))

    await waitFor(() => expect(api.createSale).toHaveBeenCalledTimes(1))
    const sent = api.createSale.mock.calls[0][0]
    expect(sent).toMatchObject({
      business_id: 'biz',
      branch_id: 'br1',
      expected_total: '1.050',
      lines: [{ product_id: 'p1', variant_id: null, quantity: '1' }],
      payments: [{ method: 'cash', amount: '1.050', tendered: '2.000' }],
      customer_id: null,
    })
    expect(sent.idempotency_key).toMatch(/^[0-9a-f-]{36}$/)

    const done = await screen.findByRole('dialog', { name: 'Sale completed' })
    expect(within(done).getAllByText('INV-2026-000001').length).toBeGreaterThan(0)
    expect(await within(done).findByRole('button', { name: 'Print receipt' })).toBeInTheDocument()
    // The printable copy is bilingual.
    expect(document.querySelector('.print-root')?.textContent).toContain('فاتورة ضريبية')
  })

  it('blocks cash without an open drawer and credit without a customer', async () => {
    api.openSession.mockResolvedValue(null)
    const user = userEvent.setup()
    renderPos()
    expect(await screen.findByText('Open the cash drawer to take cash payments.')).toBeInTheDocument()
    await scanCharger(user)
    const charge = screen.getByRole('button', { name: /^Charge/ })
    await waitFor(() => expect(charge).toBeEnabled())
    await user.click(charge)
    const dialog = await screen.findByRole('dialog', { name: 'Payment' })
    const complete = within(dialog).getByRole('button', { name: 'Complete sale' })
    expect(complete).toBeDisabled()

    // Switch to card for half the amount → the rest would be credit, which needs a customer.
    await user.click(within(dialog).getByRole('radio', { name: 'Card' }))
    const amount = within(dialog).getByLabelText('Paid')
    await user.clear(amount)
    await user.type(amount, '0.5')
    expect(within(dialog).getByText('Choose a customer to leave a balance on credit.')).toBeInTheDocument()
    expect(complete).toBeDisabled()
    expect(api.createSale).not.toHaveBeenCalled()
  })

  it('asks for the price of an open-price item; a cashier may set it', async () => {
    api.openSession.mockResolvedValue(session)
    const user = userEvent.setup()
    renderPos()
    const box = await screen.findByRole('combobox')
    await user.type(box, 'RCH{Enter}')
    const ask = await screen.findByRole('dialog', { name: 'Enter the price' })
    await user.click(within(ask).getByRole('button', { name: 'Add' }))
    expect(within(ask).getByText('Enter an amount above zero (up to 3 decimals).')).toBeInTheDocument()
    await user.type(within(ask).getByLabelText('Price'), '5')
    await user.click(within(ask).getByRole('button', { name: 'Add' }))
    await screen.findByText('Recharge card')
    expect(screen.getByLabelText('Price')).toHaveValue('5.000')
    const charge = screen.getByRole('button', { name: /^Charge/ })
    await waitFor(() => expect(charge).toHaveTextContent('5.000'))
  })

  it('offers an explicit credit sale and a way to choose the customer', async () => {
    api.openSession.mockResolvedValue(session)
    const user = userEvent.setup()
    renderPos()
    await scanCharger(user)
    const charge = screen.getByRole('button', { name: /^Charge/ })
    await waitFor(() => expect(charge).toBeEnabled())
    await user.click(charge)
    const dialog = await screen.findByRole('dialog', { name: 'Payment' })
    await user.click(within(dialog).getByRole('button', { name: 'Sell on credit (pay later)' }))
    expect(within(dialog).getByText(/Choose a customer to leave a balance on credit/)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Complete sale' })).toBeDisabled()
    await user.click(within(dialog).getByRole('button', { name: 'Choose customer' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Payment' })).not.toBeInTheDocument())
  })

  it('cashiers cannot edit prices', async () => {
    api.openSession.mockResolvedValue(session)
    const user = userEvent.setup()
    renderPos()
    await scanCharger(user)
    expect(screen.queryByLabelText('Price')).not.toBeInTheDocument()
  })

  it('managers can discount; the preview total follows', async () => {
    perms.list = [...perms.list, 'sale.discount']
    api.openSession.mockResolvedValue(session)
    const user = userEvent.setup()
    renderPos()
    await scanCharger(user)
    const discount = await screen.findByLabelText('Discount')
    await user.type(discount, '0.05')
    await waitFor(() => expect(screen.getByRole('button', { name: /^Charge/ })).toHaveTextContent('1.000'))
    perms.list = perms.list.filter((p) => p !== 'sale.discount')
  })
})
