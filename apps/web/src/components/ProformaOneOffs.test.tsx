import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import type { ProformaItem } from '../data/api/sales'

/** Converting a proforma: each one-off line becomes an item, then sells at the proforma price. */
const api = vi.hoisted(() => ({ quickAdd: vi.fn(), get: vi.fn() }))
vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('../app/business', () => ({
  useBusiness: () => ({ businessId: 'biz', canWrite: () => true }),
  useUnits: () => ({ data: [{ id: 'pcs', allows_decimal: false }] }),
  useLocalName: () => (en: string) => en,
  useArabicDocs: () => false,
}))
vi.mock('../data/api/catalog', () => ({ catalogService: { quickAdd: api.quickAdd, get: api.get } }))

const { ProformaOneOffs } = await import('./ProformaOneOffs')

const line: ProformaItem = {
  id: 'i2',
  line_no: 2,
  product_id: null,
  variant_id: null,
  sku: null,
  custom: true,
  name_en: 'Installation on site',
  name_ar: null,
  quantity: '2.000',
  unit_price: '10.500',
  price_includes_vat: true,
  line_discount: '0.000',
  invoice_discount: '0.000',
  tax_code: 'STD',
  tax_rate: '5.000',
  line_gross: '21.000',
  line_net: '20.000',
  line_vat: '1.000',
  line_total: '21.000',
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

describe('proforma one-off lines at conversion', () => {
  it('creates the item with the line name and price, then continues with the proforma price', async () => {
    const user = userEvent.setup()
    const onDone = vi.fn()
    api.quickAdd.mockResolvedValue({ id: 'p9' })
    api.get.mockResolvedValue({
      id: 'p9',
      sku: 'INSTALLATION-ON-SITE',
      name_en: 'Installation on site',
      name_ar: null,
      purchase_price: null,
      tax_code: 'STD',
      selling_price: '10.500',
      price_includes_vat: true,
      unit_id: 'pcs',
      open_price: false,
    })
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProformaOneOffs number="PF-2026-00003" lines={[line]} onDone={onDone} />
      </QueryClientProvider>,
    )
    const go = screen.getByRole('button', { name: 'Continue to the sales screen' })
    expect(go).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Create item' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByDisplayValue('Installation on site')).toBeInTheDocument()
    expect(within(dialog).getByDisplayValue('10.500')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: /add/i }))
    await waitFor(() =>
      expect(api.quickAdd).toHaveBeenCalledWith(
        expect.objectContaining({ name_en: 'Installation on site', selling_price: '10.500' }),
      ),
    )
    expect(await screen.findByText('Will be sold as: Installation on site')).toBeInTheDocument()
    await user.click(go)
    expect(onDone).toHaveBeenCalledWith({
      i2: expect.objectContaining({ product_id: 'p9', quantity: '2', price: '10.500', fixed_price: true, key: 'p9::2' }),
    })
  })
})
