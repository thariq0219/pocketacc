import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { addDays, todayLocal } from '../lib/localDate'

/** Simple accounts home: today's sales, missing days, this month and the latest bills. */
const state = vi.hoisted(() => ({
  perms: [] as string[],
  dailySales: vi.fn(),
  bills: vi.fn(),
  run: vi.fn(),
  balances: vi.fn(),
}))
vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('../app/business', () => ({
  useBusiness: () => ({
    businessId: 'biz',
    can: (p: string) => state.perms.includes(p),
    canWrite: (p: string) => state.perms.includes(p),
  }),
  useSuppliers: () => ({ data: [{ id: 's1', name: 'Oman Power' }] }),
}))
vi.mock('../data/api/accounts', () => ({ accountsService: { dailySales: state.dailySales, bills: state.bills } }))
vi.mock('../data/api/reports', () => ({ reportService: { run: state.run } }))
vi.mock('../data/api/purchasing', () => ({ purchasingService: { balances: state.balances } }))

const { SimpleHome } = await import('./simpleHome')
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <SimpleHome />
      </MemoryRouter>
    </QueryClientProvider>,
  )
const today = todayLocal()
const day = (d: string, total: string) => ({ id: d + total, business_date: d, total })
const bill = (id: string, total: string, paid: string | null) => ({
  id,
  supplier_id: 's1',
  invoice_date: today,
  status: 'posted',
  grand_total: total,
  paid_method: paid,
})

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
afterEach(cleanup)
beforeEach(() => {
  state.perms = ['sale.daily_totals', 'purchase.write', 'report.financial']
  state.dailySales.mockResolvedValue([day(today, '40.000'), day(today, '10.500'), day(addDays(today, -2), '30.000')])
  state.bills.mockResolvedValue([bill('b1', '25.000', null), bill('b2', '12.000', 'cash')])
  state.run.mockResolvedValue({
    summary: { sales: '900.000', cost_of_sales: '400.000', expenses_total: '150.000', net_profit: '350.000', expenses: [] },
  })
  state.balances.mockResolvedValue([
    { supplier_id: 's1', balance: '25.000' },
    { supplier_id: 's2', balance: '-5.000' },
  ])
})

describe('Simple accounts home', () => {
  it("shows today's total across branches, and which of the last 7 days are missing", async () => {
    show()
    const todayLink = await screen.findByRole('link', { name: /Today's sales/ })
    expect(todayLink).toHaveAttribute('href', `/daily-sales?date=${today}`)
    expect(await within(todayLink).findByText(/50\.500/)).toBeInTheDocument()
    expect(screen.getByText('Days without sales: 5')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: `${addDays(today, -1)}: Not entered yet` })).toHaveAttribute(
      'href',
      `/daily-sales?date=${addDays(today, -1)}`,
    )
    expect(screen.getByRole('link', { name: /Add a bill/ })).toHaveAttribute('href', '/bills?add=1')
  })

  it('this month: sales, bills and expenses, profit, owed to suppliers; latest bills', async () => {
    show()
    expect(await screen.findByText(/900\.000/)).toBeInTheDocument()
    expect(screen.getByText(/550\.000/)).toBeInTheDocument()
    expect(screen.getByText(/350\.000/)).toBeInTheDocument()
    expect(screen.getByText('Unpaid bills: 1')).toBeInTheDocument()
    expect(await screen.findAllByText('Oman Power')).toHaveLength(2)
  })

  it('without the money reports: no profit figures; without bills: no bill button', async () => {
    state.perms = ['sale.daily_totals']
    show()
    expect(await screen.findByRole('link', { name: /Today's sales/ })).toBeInTheDocument()
    expect(screen.queryByText('Profit')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Add a bill/ })).not.toBeInTheDocument()
    expect(state.run).not.toHaveBeenCalled()
  })

  it('tells someone who can enter sales that today is not entered yet', async () => {
    state.dailySales.mockResolvedValue([])
    show()
    expect(await screen.findByText('Not entered yet – tap to enter')).toBeInTheDocument()
    expect(screen.getByText('Days without sales: 7')).toBeInTheDocument()
  })
})
