import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'

/** Reports page: only the reports the role may see, totals, VAT summary. */
const state = vi.hoisted(() => ({ perms: [] as string[], run: vi.fn() }))
vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('../app/layouts', () => ({ AppLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('../app/business', () => ({
  useBusiness: () => ({ businessId: 'biz', can: (p: string) => state.perms.includes(p) }),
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
})
