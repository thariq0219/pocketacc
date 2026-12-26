import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'

/** Reports page: only the reports the role may see, totals, VAT summary. */
const state = vi.hoisted(() => ({ perms: [] as string[], run: vi.fn(), edition: 'full' as 'full' | 'simple' }))
vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('../app/layouts', () => ({ AppLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('../app/business', () => ({
  useBusiness: () => ({
    businessId: 'biz',
    can: (p: string) => state.perms.includes(p),
    membership: { edition: state.edition },
  }),
  useBranches: () => ({ data: [{ id: 'br1', name_en: 'Main', name_ar: null, is_active: true }] }),
  useLocalName: () => (en: string) => en,
}))
vi.mock('../data/api/reports', async (orig) => ({
  ...(await orig<typeof import('../data/api/reports')>()),
  reportService: { run: state.run },
}))

const { ReportsPage } = await import('./reports')

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <ReportsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
afterEach(cleanup)
beforeEach(() => {
  state.run.mockReset()
  state.edition = 'full'
})

describe('reports page', () => {
  it('a sales-only role gets sales reports with totals, without purchases or VAT', async () => {
    state.perms = ['report.sales']
    state.run.mockResolvedValue({
      kind: 'sales_by_day',
      rows: [
        { period: '2026-12-01', invoices: 3, returns: '0.000', net: '10.000', vat: '0.500', total: '10.500' },
        { period: '2026-12-02', invoices: 1, returns: '1.050', net: '-0.500', vat: '-0.025', total: '-0.525' },
      ],
      financial: false,
    })
    show()
    const select = screen.getByLabelText('Report')
    const options = within(select)
      .getAllByRole('option')
      .map((o) => o.textContent)
    expect(options).toContain('Daily sales')
    expect(options).not.toContain('VAT summary')
    expect(options).not.toContain('Purchases by supplier')
    const table = await screen.findByRole('table')
    const total = within(table).getByText('Total').closest('tr')!
    expect(total).toHaveTextContent('4')
    expect(total).toHaveTextContent('9.975')
    expect(state.run).toHaveBeenCalledWith('biz', 'sales_by_day', expect.any(String), expect.any(String), undefined)
  })

  it('the VAT summary shows output, input and what is payable', async () => {
    state.perms = ['report.sales', 'report.financial']
    state.run.mockImplementation(async (_b: string, kind: string) =>
      kind === 'vat_summary'
        ? {
            kind,
            summary: {
              output: [{ tax_code: 'STD', rate: '5.000', taxable: '200.000', vat: '10.000' }],
              output_vat: '10.000',
              input_net: '80.000',
              input_vat: '4.000',
              net_vat: '6.000',
            },
          }
        : { kind, rows: [], financial: true },
    )
    const user = userEvent.setup()
    show()
    await user.selectOptions(screen.getByLabelText('Report'), 'vat_summary')
    await waitFor(() => expect(screen.getByText('VAT payable')).toBeInTheDocument())
    expect(screen.getByText('VAT payable').nextSibling).toHaveTextContent('6.000')
    expect(screen.getByText(/checked by your tax advisor/)).toBeInTheDocument()
  })

  it('Simple accounts open on profit and loss, without cashier or item reports', async () => {
    state.perms = ['report.sales', 'report.financial']
    state.edition = 'simple'
    state.run.mockResolvedValue({
      kind: 'profit_and_loss',
      summary: {
        sales: '1000.000',
        cost_of_sales: '600.000',
        gross_profit: '400.000',
        expenses: [{ category_id: 'c1', code: 'rent', name_en: 'Rent', name_ar: null, amount: '450.000' }],
        expenses_total: '450.000',
        net_profit: '-50.000',
      },
    })
    show()
    const options = within(screen.getByLabelText('Report'))
      .getAllByRole('option')
      .map((o) => o.textContent)
    expect(options[0]).toBe('Profit and loss')
    expect(options).toContain('Expenses by category')
    expect(options).not.toContain('Sales by cashier')
    expect(await screen.findByText('Gross profit')).toBeInTheDocument()
    expect(screen.getByText('Rent')).toBeInTheDocument()
    expect(screen.getByText('Net loss').parentElement).toHaveTextContent('50.000')
    expect(state.run).toHaveBeenCalledWith('biz', 'profit_and_loss', expect.any(String), expect.any(String), undefined)
  })
})
