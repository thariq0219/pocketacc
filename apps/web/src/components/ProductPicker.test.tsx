import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'

/** Search box: arrow keys move through the results, Enter picks the highlighted one. */
vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('../app/business', () => ({ useLocalName: () => (en: string) => en }))
const item = (id: string, name: string) => ({
  id,
  sku: id.toUpperCase(),
  name_en: name,
  name_ar: null,
  selling_price: '1.000',
  purchase_price: null,
  price_includes_vat: true,
  tax_code: 'STD',
  unit_id: 'pcs',
  has_variants: false,
  track_stock: true,
  open_price: false,
})
vi.mock('../data/api/catalog', () => ({
  catalogService: {
    search: async () => ({ total: 3, items: [item('c1', 'Cable 1 m'), item('c2', 'Cable 2 m'), item('c3', 'Car charger')] }),
    lookup: async () => null,
  },
}))

const { ProductPicker } = await import('./ProductPicker')

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
afterEach(cleanup)

describe('product search with the keyboard', () => {
  it('ArrowDown / ArrowUp highlight a result and Enter adds it', async () => {
    const user = userEvent.setup()
    const onPick = vi.fn()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProductPicker businessId="biz" onPick={onPick} />
      </QueryClientProvider>,
    )
    const box = screen.getByRole('combobox')
    await user.type(box, 'ca')
    await screen.findByText('Cable 1 m')
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowUp}')
    expect(screen.getByRole('option', { selected: true })).toHaveTextContent('Cable 2 m')
    await user.keyboard('{Enter}')
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ product_id: 'c2', label: 'Cable 2 m' }))
    expect(box).toHaveValue('')
  })

  it('a quantity typed first goes with the highlighted result', async () => {
    const user = userEvent.setup()
    const onPick = vi.fn()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProductPicker businessId="biz" onPick={onPick} />
      </QueryClientProvider>,
    )
    await user.type(screen.getByRole('combobox'), '4*car')
    await screen.findByText('Car charger')
    await user.keyboard('{ArrowDown}{Enter}')
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ quantity: '4' }))
  })
})
