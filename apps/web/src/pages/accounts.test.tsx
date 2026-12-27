import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { AppError } from '../data/api/errors'

/** Simple accounts screens: typed daily sales totals and bills. */
const state = vi.hoisted(() => ({
  vat: true,
  perms: ['sale.daily_totals', 'purchase.write'] as string[],
  api: {
    categories: vi.fn(),
    saveCategory: vi.fn(),
    bills: vi.fn(),
    saveBill: vi.fn(),
    voidBill: vi.fn(),
    dailySales: vi.fn(),
    saveDailySales: vi.fn(),
  },
}))
vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('../app/layouts', () => ({ AppLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('../app/business', () => ({
  useBusiness: () => ({
    businessId: 'biz',
    membership: { branch_ids: null, edition: 'simple' },
    can: (p: string) => state.perms.includes(p),
    canWrite: (p: string) => state.perms.includes(p),
  }),
  useBranches: () => ({ data: [{ id: 'br1', name_en: 'Main', name_ar: null, is_active: true }] }),
  useBusinessProfile: () => ({ data: { vat_registered: state.vat } }),
  useSuppliers: () => ({ data: [{ id: 's1', name: 'Oman Power' }] }),
  useLocalName: () => (en: string) => en,
}))
vi.mock('../data/api/accounts', () => ({ accountsService: state.api }))

const { BillsPage, DailySalesPage } = await import('./accounts')

const show = (page: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{page}</MemoryRouter>
    </QueryClientProvider>,
  )

const categories = [
  {
    id: 'goods',
    business_id: null,
    code: 'goods',
    name_en: 'Goods for resale',
    name_ar: null,
    kind: 'cost_of_sales',
    sort: 10,
    is_active: true,
  },
  { id: 'rent', business_id: null, code: 'rent', name_en: 'Rent', name_ar: null, kind: 'expense', sort: 20, is_active: true },
  { id: 'own', business_id: 'biz', code: null, name_en: 'Cleaning', name_ar: null, kind: 'expense', sort: 100, is_active: true },
]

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
  Object.values(state.api).forEach((f) => f.mockReset())
  state.vat = true
  state.api.categories.mockResolvedValue(categories)
  state.api.bills.mockResolvedValue([])
  state.api.dailySales.mockResolvedValue([])
})

describe('daily sales', () => {
  it('saves a day by payment method with the VAT inside it', async () => {
    state.api.saveDailySales.mockResolvedValue({ id: 'd1', version: 1 })
    const user = userEvent.setup()
    show(<DailySalesPage />)
    await user.type(await screen.findByLabelText('Cash'), '100')
    await user.type(screen.getByLabelText('Card'), '50.5')
    await user.type(screen.getByLabelText('VAT included'), '7.17')
    expect(screen.getByText('Total').parentElement).toHaveTextContent('150.500')
    await user.click(screen.getByRole('button', { name: 'Save the day' }))
    await waitFor(() => expect(state.api.saveDailySales).toHaveBeenCalled())
    expect(state.api.saveDailySales.mock.calls[0][0]).toMatchObject({
      business_id: 'biz',
      branch_id: 'br1',
      cash: '100',
      card: '50.5',
      bank_transfer: '0',
      credit: '0',
      vat: '7.17',
    })
    expect(state.api.saveDailySales.mock.calls[0][0]).not.toHaveProperty('version')
    expect(await screen.findByText('Saved.')).toBeInTheDocument()
  })

  it('loads a saved day, sends its version and explains a refused day', async () => {
    state.vat = false
    state.api.dailySales.mockResolvedValue([
      {
        id: 'd1',
        branch_id: 'br1',
        business_date: '2026-12-01',
        cash: '80.000',
        card: '0.000',
        bank_transfer: '0.000',
        credit: '20.000',
        total: '100.000',
        vat: '0.000',
        notes: null,
        version: 3,
      },
    ])
    state.api.saveDailySales.mockRejectedValue(new AppError('day_has_sales'))
    const user = userEvent.setup()
    show(<DailySalesPage />)
    expect(await screen.findByLabelText('Cash')).toHaveValue('80')
    expect(screen.queryByLabelText('VAT included')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Update the day' }))
    await waitFor(() => expect(state.api.saveDailySales.mock.calls[0][0]).toMatchObject({ version: 3, credit: '20' }))
    expect(state.api.saveDailySales.mock.calls[0][0]).not.toHaveProperty('vat')
    expect(await screen.findByText(/already has sales made in the app/)).toBeInTheDocument()
  })
})

describe('bills', () => {
  it('records a bill for a new payee, paid now', async () => {
    state.api.saveBill.mockResolvedValue({ id: 'b1', number: 'PUR-1', total: '105.000', replayed: false })
    const user = userEvent.setup()
    show(<BillsPage />)
    await user.click(await screen.findByRole('button', { name: 'Record a bill' }))
    const dialog = screen.getByRole('dialog')
    await user.type(within(dialog).getByLabelText('Supplier or payee'), 'Landlord')
    expect(within(dialog).getByText(/A new supplier is added/)).toBeInTheDocument()
    await user.selectOptions(within(dialog).getByLabelText('Category'), 'rent')
    await user.type(within(dialog).getByLabelText('Amount excl. VAT'), '100')
    await user.type(within(dialog).getByLabelText('VAT'), '5')
    await user.selectOptions(within(dialog).getByLabelText('Paid now?'), 'bank_transfer')
    await user.type(within(dialog).getByLabelText(/Reference/), 'TRX9')
    // VAT for a supplier without a VAT number: the number is asked, checked and sent.
    const vatNo = within(dialog).getByLabelText('Supplier VAT number')
    await user.type(vatNo, 'OM123')
    await user.click(within(dialog).getByRole('button', { name: 'Save bill' }))
    expect(await within(dialog).findByText(/Omani numbers are OM followed by 10 digits/)).toBeInTheDocument()
    expect(state.api.saveBill).not.toHaveBeenCalled()
    await user.clear(vatNo)
    await user.type(vatNo, 'om 1100 123456')
    await user.click(within(dialog).getByRole('button', { name: 'Save bill' }))
    await waitFor(() => expect(state.api.saveBill).toHaveBeenCalled())
    const p = state.api.saveBill.mock.calls[0][0]
    expect(p).toMatchObject({
      business_id: 'biz',
      branch_id: 'br1',
      supplier_name: 'Landlord',
      category_id: 'rent',
      net: '100',
      vat: '5',
      paid: { method: 'bank_transfer', reference: 'TRX9' },
      supplier_vat_number: 'OM1100123456',
    })
    expect(p.idempotency_key).toMatch(/^[0-9a-f-]{36}$/)
    expect(await screen.findByText('Bill PUR-1 recorded.')).toBeInTheDocument()
  })

  it('uses a known supplier, owes the bill, and hides VAT when not registered', async () => {
    state.vat = false
    state.api.saveBill.mockResolvedValue({ id: 'b2', number: 'PUR-2', total: '30.000', replayed: false })
    const user = userEvent.setup()
    show(<BillsPage />)
    await user.click(await screen.findByRole('button', { name: 'Record a bill' }))
    const dialog = screen.getByRole('dialog')
    await user.type(within(dialog).getByLabelText('Supplier or payee'), 'oman power')
    await user.selectOptions(within(dialog).getByLabelText('Category'), 'own')
    expect(within(dialog).queryByLabelText('VAT')).not.toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('Amount'), '30')
    await user.click(within(dialog).getByRole('button', { name: 'Save bill' }))
    await waitFor(() => expect(state.api.saveBill).toHaveBeenCalled())
    const p = state.api.saveBill.mock.calls[0][0]
    expect(p).toMatchObject({ supplier_id: 's1', net: '30' })
    expect(p).not.toHaveProperty('supplier_name')
    expect(p).not.toHaveProperty('paid')
    expect(p).not.toHaveProperty('vat')
  })

  it('lists bills with how they were paid and voids one with a reason', async () => {
    const bill = {
      id: 'b1',
      branch_id: 'br1',
      supplier_id: 's1',
      number: 'PUR-1',
      status: 'posted',
      supplier_invoice_no: 'INV-7',
      invoice_date: '2026-12-02',
      category_id: 'rent',
      description: 'December',
      subtotal: '100.000',
      vat_total: '5.000',
      grand_total: '105.000',
      created_at: '',
      paid_method: null,
    }
    state.api.bills.mockResolvedValue([bill, { ...bill, id: 'b2', number: 'PUR-2', paid_method: 'cash', grand_total: '10.000' }])
    state.api.voidBill.mockResolvedValue(undefined)
    vi.spyOn(window, 'prompt').mockReturnValue('Entered twice')
    const user = userEvent.setup()
    show(<BillsPage />)
    const table = await screen.findByRole('table')
    expect(within(table).getByText('Unpaid')).toBeInTheDocument()
    expect(within(table).getByText('Cash')).toBeInTheDocument()
    expect(within(table).getAllByText('Total').at(-1)!.closest('tr')).toHaveTextContent('115.000')
    await user.click(within(table).getAllByRole('button', { name: 'Void' })[0])
    await waitFor(() => expect(state.api.voidBill).toHaveBeenCalledWith('b1', 'Entered twice'))
    expect(await screen.findByText('Bill voided.')).toBeInTheDocument()
  })

  it('adds an own expense category', async () => {
    state.api.saveCategory.mockResolvedValue('c9')
    const user = userEvent.setup()
    show(<BillsPage />)
    await user.click(await screen.findByRole('button', { name: 'Categories' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/Goods for resale/)).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('New category'), 'Insurance')
    await user.click(within(dialog).getByRole('button', { name: 'Add' }))
    await waitFor(() =>
      expect(state.api.saveCategory).toHaveBeenCalledWith({ business_id: 'biz', name_en: 'Insurance', kind: 'expense' }),
    )
  })
})

describe('opened from the home screen', () => {
  const at = (url: string, page: React.ReactNode) =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={[url]}>{page}</MemoryRouter>
      </QueryClientProvider>,
    )

  it('a day link opens that day; the arrows move a day, never past today', async () => {
    const user = userEvent.setup()
    at('/daily-sales?date=2026-12-20', <DailySalesPage />)
    const date = await screen.findByLabelText('Day')
    expect(date).toHaveValue('2026-12-20')
    await waitFor(() => expect(state.api.dailySales).toHaveBeenCalledWith('biz', '2026-12-20', '2026-12-20', 'br1'))
    await user.click(screen.getByRole('button', { name: 'Previous day' }))
    expect(screen.getByLabelText('Day')).toHaveValue('2026-12-19')
    await user.click(screen.getByRole('button', { name: 'Next day' }))
    await user.click(screen.getByRole('button', { name: 'Next day' }))
    expect(screen.getByLabelText('Day')).toHaveValue('2026-12-21')
  })

  it('a future or broken date falls back to today', async () => {
    at('/daily-sales?date=2999-01-01', <DailySalesPage />)
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Muscat' }).format(new Date())
    expect(await screen.findByLabelText('Day')).toHaveValue(today)
    expect(screen.getByRole('button', { name: 'Next day' })).toBeDisabled()
  })

  it('"Add a bill" opens the bill form straight away', async () => {
    at('/bills?add=1', <BillsPage />)
    expect(await screen.findByRole('heading', { name: 'Record a bill' })).toBeInTheDocument()
  })
})

describe('bills without a supplier', () => {
  it('a cost paid now without VAT needs no supplier; unpaid it does', async () => {
    state.api.saveBill.mockResolvedValue({ id: 'b2', number: 'PUR-2', total: '250.000', replayed: false })
    const user = userEvent.setup()
    show(<BillsPage />)
    await user.click(await screen.findByRole('button', { name: 'Record a bill' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/Leave empty for a cost paid now without VAT/)).toBeInTheDocument()
    await user.selectOptions(within(dialog).getByLabelText('Category'), 'rent')
    await user.type(within(dialog).getByLabelText('Amount excl. VAT'), '250')
    await user.click(within(dialog).getByRole('button', { name: 'Save bill' }))
    expect(await within(dialog).findByText(/a bill not paid now is owed to someone/)).toBeInTheDocument()
    await user.selectOptions(within(dialog).getByLabelText('Paid now?'), 'cash')
    await user.click(within(dialog).getByRole('button', { name: 'Save bill' }))
    await waitFor(() => expect(state.api.saveBill).toHaveBeenCalled())
    const p = state.api.saveBill.mock.calls[0][0]
    expect(p).not.toHaveProperty('supplier_name')
    expect(p).not.toHaveProperty('supplier_id')
    expect(p).toMatchObject({ net: '250', paid: { method: 'cash' } })
  })

  it('VAT without a supplier is refused before saving', async () => {
    const user = userEvent.setup()
    show(<BillsPage />)
    await user.click(await screen.findByRole('button', { name: 'Record a bill' }))
    const dialog = screen.getByRole('dialog')
    await user.selectOptions(within(dialog).getByLabelText('Category'), 'rent')
    await user.type(within(dialog).getByLabelText('Amount excl. VAT'), '100')
    await user.type(within(dialog).getByLabelText('VAT'), '5')
    await user.selectOptions(within(dialog).getByLabelText('Paid now?'), 'cash')
    await user.click(within(dialog).getByRole('button', { name: 'Save bill' }))
    expect(await within(dialog).findByText(/VAT can be claimed only with the supplier/)).toBeInTheDocument()
    expect(state.api.saveBill).not.toHaveBeenCalled()
  })
})
