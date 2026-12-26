import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'

/** Product import: only the name column is required; a file nothing can be read from says so. */
const state = vi.hoisted(() => ({ importProducts: vi.fn() }))
vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('../app/layouts', () => ({ AppLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('./products', () => ({ CatalogNav: () => null }))
vi.mock('../app/business', () => ({
  useBusiness: () => ({ businessId: 'biz', canWrite: () => true, can: () => true }),
  useLocalName: () => (en: string) => en,
}))
vi.mock('../data/api/catalog', async (orig) => ({
  ...(await orig<typeof import('../data/api/catalog')>()),
  catalogService: { importProducts: state.importProducts },
}))

const { ImportPage } = await import('./catalogTools')

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ImportPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
const csv = (text: string) => new File([text], 'items.csv', { type: 'text/csv' })

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
afterEach(cleanup)
beforeEach(() => state.importProducts.mockReset())

describe('product import', () => {
  it('imports a file without a SKU column (SKUs are made from the names)', async () => {
    const user = userEvent.setup()
    state.importProducts.mockResolvedValue({ created: 2, updated: 0, errors: [] })
    const { container } = show()
    await user.upload(
      container.querySelector('input[type=file]')!,
      csv('Item Name,Unit Price,Barcode\nCable,1.250,\nCharger,3.500,\n'),
    )
    expect(await screen.findByText('Cable')).toBeInTheDocument()
    const start = screen.getByRole('button', { name: /start import/i })
    expect(start).toBeEnabled()
    await user.click(start)
    await waitFor(() => expect(state.importProducts).toHaveBeenCalledTimes(1))
    expect(state.importProducts.mock.calls[0][1]).toEqual([
      { sku: '', name_en: 'Cable', selling_price: '1.250' },
      { sku: '', name_en: 'Charger', selling_price: '3.500' },
    ])
  })

  it('warns when Excel turned barcodes into 6.29E+12', async () => {
    const user = userEvent.setup()
    const { container } = show()
    await user.upload(
      container.querySelector('input[type=file]')!,
      csv(
        'name_en,sku,unit,barcode,selling_price\nBlue Ballpoint Pen,PA-00008,pcs,6.29E+12,0.255\nLaundry Detergent 2kg,PA-00015,bag,6.29E+12,3.23\n',
      ),
    )
    expect(await screen.findByText(/2 barcodes look like 6.29E\+12/)).toBeInTheDocument()
  })

  it('explains a file whose columns it does not recognise', async () => {
    const user = userEvent.setup()
    const { container } = show()
    await user.upload(container.querySelector('input[type=file]')!, csv('Foo,Bar\n1,2\n'))
    expect(await screen.findByText(/No products found in this file/)).toBeInTheDocument()
  })

  it('without a name column, says which column is missing', async () => {
    const user = userEvent.setup()
    const { container } = show()
    await user.upload(container.querySelector('input[type=file]')!, csv('sku,price\nA-1,1.000\n'))
    expect(await screen.findByText(/Missing required columns: name_en/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /start import/i })).toBeDisabled()
  })
})
