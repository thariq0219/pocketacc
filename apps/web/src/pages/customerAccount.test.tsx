import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import i18n from '../i18n'

/** Customer account: balance, open invoices and receiving a payment (mocked services). */
const api = vi.hoisted(() => ({ statement: vi.fn(), receive: vi.fn(), voidReceipt: vi.fn() }))

vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('../app/AuthProvider', () => {
  const active = {
    business_id: 'biz',
    name_en: 'Gulf Mobiles',
    name_ar: null,
    business_status: 'active',
    role_code: 'cashier',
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
  businessService: { myPermissions: async () => ['sale.create', 'customer.write'] },
}))
vi.mock('../data/api/catalog', () => ({
  catalogService: {
    branches: async () => [{ id: 'br1', code: 'B01', name_en: 'Main', name_ar: null, is_active: true }],
  },
}))
vi.mock('../data/api/sales', () => ({
  salesService: {
    business: async () => ({
      id: 'biz',
      name_en: 'Gulf Mobiles',
      name_ar: null,
      legal_name: null,
      vat_registered: false,
      vat_number: null,
      cr_number: null,
      mobile: '+96891234567',
      address: {},
      settings: { receipt_paper: '80mm' },
    }),
    customerStatement: api.statement,
    receivePayment: api.receive,
    voidReceipt: api.voidReceipt,
    logoDataUrl: async () => null,
  },
}))

const { CustomerAccountPage } = await import('./customerAccount')

const statement = {
  customer: { id: 'c1', name: 'Salim', mobile: '+96899112233', email: null, vat_number: null, is_active: true },
  balance: '16.000',
  period: { from: null, to: '2026-12-26', opening: '0.000', closing: '16.000', count: 1, truncated: false },
  open_invoices: [
    {
      sale_id: 's1',
      invoice_number: 'INV-2026-000001',
      date: '2026-12-20',
      total: '10.000',
      on_credit: '10.000',
      collected: '0.000',
      open: '10.000',
    },
    {
      sale_id: 's2',
      invoice_number: 'INV-2026-000002',
      date: '2026-12-21',
      total: '10.000',
      on_credit: '6.000',
      collected: '0.000',
      open: '6.000',
    },
  ],
  entries: [
    {
      at: '2026-12-20T08:00:00Z',
      date: '2026-12-20',
      kind: 'invoice',
      id: 's1',
      number: 'INV-2026-000001',
      debit: '10.000',
      credit: null,
      balance: '10.000',
      note: null,
    },
  ],
  receipts: [],
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/customers/c1']}>
        <Routes>
          <Route path="/customers/:id" element={<CustomerAccountPage />} />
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
  api.statement.mockReset()
  api.receive.mockReset()
  api.statement.mockResolvedValue(statement)
})

describe('Customer account', () => {
  it('shows the balance and the unpaid invoices', async () => {
    renderPage()
    expect(await screen.findByRole('heading', { name: 'Salim' })).toBeInTheDocument()
    expect(screen.getByText('INV-2026-000002')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Receive payment' })).toBeInTheDocument()
  })

  it('cannot take more than the customer owes', async () => {
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Receive payment' }))
    const dialog = await screen.findByRole('dialog')
    const amount = within(dialog).getByLabelText('Amount')
    expect(amount).toHaveValue('16.000')
    await user.clear(amount)
    await user.type(amount, '20')
    await user.click(within(dialog).getByRole('button', { name: 'Record payment' }))
    expect(await within(dialog).findByText(/owes only/)).toBeInTheDocument()
    expect(api.receive).not.toHaveBeenCalled()
  })

  it('records a card payment and opens the receipt', async () => {
    api.receive.mockResolvedValue({
      id: 'r1',
      number: 'RCV-2026-00001',
      amount: '12.500',
      change: '0.000',
      balance: '3.500',
      allocations: [
        { sale_id: 's1', invoice_number: 'INV-2026-000001', amount: '10.000' },
        { sale_id: 's2', invoice_number: 'INV-2026-000002', amount: '2.500' },
      ],
      replayed: false,
    })
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Receive payment' }))
    const dialog = await screen.findByRole('dialog')
    const amount = within(dialog).getByLabelText('Amount')
    await user.clear(amount)
    await user.type(amount, '12.5')
    await user.click(within(dialog).getByRole('radio', { name: 'Card' }))
    await user.type(within(dialog).getByLabelText(/Reference/), 'APP-778')
    await user.click(within(dialog).getByRole('button', { name: 'Record payment' }))
    expect(api.receive).toHaveBeenCalledWith(
      expect.objectContaining({
        customer_id: 'c1',
        branch_id: 'br1',
        method: 'card',
        amount: expect.stringMatching(/^12\.50*$/),
        reference: 'APP-778',
      }),
    )
    expect(await screen.findByText(/Balance remaining: 3.500/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Print receipt' })).toBeInTheDocument()
  })
})

describe('Customer account: choose invoices', () => {
  it('locks the payment to the invoices ticked, with their amounts', async () => {
    api.receive.mockResolvedValue({
      id: 'r2',
      number: 'RCV-2026-00002',
      amount: '6.000',
      change: '0.000',
      balance: '10.000',
      allocations: [{ sale_id: 's2', invoice_number: 'INV-2026-000002', amount: '6.000' }],
      replayed: false,
    })
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Receive payment' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('radio', { name: 'Choose invoices' }))
    await user.click(within(dialog).getByRole('button', { name: 'Record payment' }))
    expect(await within(dialog).findByText('Tick at least one invoice.')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('checkbox', { name: /INV-2026-000002/ }))
    expect(within(dialog).getByLabelText('Amount for INV-2026-000002')).toHaveValue('6.000')
    await user.click(within(dialog).getByRole('radio', { name: 'Card' }))
    await user.click(within(dialog).getByRole('button', { name: 'Record payment' }))
    expect(api.receive).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: '6.000',
        allocations: [{ sale_id: 's2', amount: '6.000' }],
      }),
    )
  })

  it('shows the statement with opening and closing balances', async () => {
    renderPage()
    expect((await screen.findAllByText('Opening balance')).length).toBeGreaterThan(0)
    expect(screen.getAllByText('Closing balance').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Print statement' })).toBeInTheDocument()
  })
})
