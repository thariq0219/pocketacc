import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'

/** Returning part of an invoice: choose quantities, see the estimate, issue the credit note. */
const api = vi.hoisted(() => ({ returnable: vi.fn(), returnSale: vi.fn() }))
vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('../app/business', () => ({ useLocalName: () => (en: string) => en }))
vi.mock('../data/api/sales', () => ({ salesService: { returnable: api.returnable, returnSale: api.returnSale } }))

const { ReturnModal } = await import('./ReturnModal')

const show = (onDone = vi.fn()) => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ReturnModal saleId="s1" open onClose={vi.fn()} onDone={onDone} />
    </QueryClientProvider>,
  )
  return onDone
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
  vi.clearAllMocks()
  api.returnable.mockResolvedValue({
    open: '4.000',
    lines: [
      { line_no: 1, sku: 'P1', name_en: 'Perfume', name_ar: null, sold: '3.000', returned: '1.000', unit_total: '5.000' },
      { line_no: 2, sku: 'P2', name_en: 'Box', name_ar: null, sold: '1.000', returned: '1.000', unit_total: '1.000' },
    ],
  })
  api.returnSale.mockResolvedValue({
    id: 'cn1',
    invoice_number: 'CN-2026-00001',
    total: '10.000',
    credited: '4.000',
    refunded: '6.000',
    replayed: false,
  })
})

describe('return items', () => {
  it('estimates credit then refund and sends the chosen lines', async () => {
    const user = userEvent.setup()
    const onDone = show()
    const qty = await screen.findByLabelText('Quantity returned of Perfume')
    expect(screen.getByText('All returned')).toBeInTheDocument()

    await user.type(qty, '3')
    await user.type(screen.getByLabelText('Reason'), 'Wrong size')
    await user.click(screen.getByRole('button', { name: 'Issue credit note' }))
    expect(await screen.findByText(/More than was sold/)).toBeInTheDocument()
    expect(api.returnSale).not.toHaveBeenCalled()

    await user.clear(qty)
    await user.type(qty, '2')
    // 2 × 5.000 = 10.000: 4.000 off what is owed, 6.000 refunded.
    expect(screen.getByText('Taken off what is owed').nextSibling).toHaveTextContent('4.000')
    expect(screen.getByText('Refund to the customer').nextSibling).toHaveTextContent('6.000')
    await user.click(screen.getByLabelText('Damaged: do not put back in stock'))
    await user.selectOptions(screen.getByLabelText('Refund by'), 'card')
    await user.click(screen.getByRole('button', { name: 'Issue credit note' }))

    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(api.returnSale).toHaveBeenCalledWith(
      expect.objectContaining({
        sale_id: 's1',
        reason: 'Wrong size',
        refund_method: 'card',
        lines: [{ line_no: 1, quantity: '2', restock: false }],
      }),
    )
  })
})
