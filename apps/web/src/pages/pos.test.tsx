import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import '../i18n'
import i18n from '../i18n'

/**
 * POS flow with mocked services: scan → cart → cash payment with change → receipt.
 * The database tests cover the server side of the same flow (supabase/tests/sales.test.ts).
 */
const perms = vi.hoisted(() => ({ list: ['product.read', 'sale.create', 'sale.view_own', 'customer.write'], deviceFull: false }))
const api = vi.hoisted(() => ({
  createSale: vi.fn(),
  openSession: vi.fn(),
  quickAdd: vi.fn(),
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
    quickAdd: api.quickAdd,
    get: async (id: string) =>
      id === 'p9'
        ? { ...detail, id: 'p9', sku: 'ROSE-OUD', name_en: 'Rose Oud', name_ar: null, selling_price: '12.500' }
        : id === 'p2'
          ? { ...detail, id: 'p2', sku: 'RCH', name_en: 'Recharge card', name_ar: null, selling_price: '0.000', open_price: true }
          : detail,
  },
}))
vi.mock('../data/api/purchasing', () => ({ purchasingService: { suppliers: async () => [] } }))
vi.mock('../data/api/devices', () => ({
  deviceService: {
    register: async () => {
      if (perms.deviceFull) throw { message: 'app_error:device_limit_reached', code: 'P0001' }
      return { id: 'dev1', device_code: 'D01', offline_max_hours: 168 }
    },
    reserveNumbers: async () => ({ status: 'active', offline_max_hours: 168, numbers: ['INV-2026-000050', 'INV-2026-000051'] }),
    snapshot: async () => ({
      products: [
        {
          id: 'p1',
          sku: 'CHG-20W',
          name_en: 'Charger 20W',
          name_ar: 'شاحن',
          unit_id: 'pcs',
          selling_price: '1.050',
          price_includes_vat: true,
          tax_code: 'STD',
          has_variants: false,
          track_stock: true,
          open_price: false,
        },
      ],
      variants: [],
      codes: [{ code: '6291041500213', product_id: 'p1', variant_id: null }],
      customers: [],
    }),
  },
}))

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
  settings: { require_cash_session: true } as Record<string, unknown>,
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
const { db } = await import('../lib/offline/db')
const { localDevice } = await import('../lib/offline/device')
const { catalogInfo } = await import('../lib/offline/catalog')

function setOnline(on: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => on })
  window.dispatchEvent(new Event(on ? 'online' : 'offline'))
}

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

afterEach(() => {
  setOnline(true)
  onlineManager.setOnline(true)
  cleanup()
})

beforeEach(async () => {
  api.createSale.mockReset()
  api.openSession.mockReset()
  perms.deviceFull = false
  localStorage.clear()
  await Promise.all([db.items.clear(), db.customers.clear(), db.meta.clear(), db.outbox.clear()])
})

describe('POS', () => {
  it('sells without a connection: the sale waits on the device and its receipt prints', async () => {
    api.openSession.mockResolvedValue(null)
    const user = userEvent.setup()
    renderPos()
    // While online the till registers, reserves invoice numbers and copies the catalog.
    await waitFor(async () => {
      expect((await localDevice('biz', 'br1'))?.numbers).toHaveLength(2)
      expect(await catalogInfo('biz')).toBeDefined()
    })
    await screen.findByRole('combobox')

    setOnline(false)
    expect(await screen.findByText(/Offline: sales are saved on this device/)).toBeInTheDocument()
    // Offline, cash needs no drawer.
    expect(screen.queryByText('Open the cash drawer to take cash payments.')).not.toBeInTheDocument()
    await scanCharger(user)

    const charge = screen.getByRole('button', { name: /^Pay(?!ment)/ })
    await waitFor(() => expect(charge).toBeEnabled())
    await user.click(charge)
    const dialog = await screen.findByRole('dialog', { name: 'Payment' })
    const tendered = within(dialog).getByLabelText('Cash received')
    await user.clear(tendered)
    await user.type(tendered, '2')
    await user.click(within(dialog).getByRole('button', { name: 'Complete sale' }))

    const done = await screen.findByRole('dialog', { name: 'Sale completed' })
    expect(within(done).getAllByText('INV-2026-000050').length).toBeGreaterThan(0)
    expect(within(done).getByText(/Saved on this device/)).toBeInTheDocument()
    expect(within(done).getByText('0.950')).toBeInTheDocument()
    expect(await within(done).findByRole('button', { name: 'Print receipt' })).toBeInTheDocument()
    // Documents are English unless the business turns on Arabic.
    expect(document.querySelector('.print-root')?.textContent).toContain('Charger 20W')
    expect(document.querySelector('.print-root')?.textContent).not.toContain('شاحن')
    expect(api.createSale).not.toHaveBeenCalled()

    const queued = await db.outbox.toArray()
    expect(queued).toHaveLength(1)
    expect(queued[0]).toMatchObject({ state: 'pending', invoice_number: 'INV-2026-000050', grand_total: '1.050' })
    expect(queued[0].payload).toMatchObject({
      offline: true,
      device_id: 'dev1',
      invoice_number: 'INV-2026-000050',
      payments: [{ method: 'cash', amount: '1.050', tendered: '2.000' }],
    })
    expect((await localDevice('biz', 'br1'))?.numbers).toEqual(['INV-2026-000051'])
  })

  it('a dropped connection during payment queues the sale with the same id and key', async () => {
    api.openSession.mockResolvedValue(session)
    api.createSale.mockRejectedValue({ message: 'TypeError: Failed to fetch', code: '' })
    const user = userEvent.setup()
    renderPos()
    await waitFor(async () => expect((await localDevice('biz', 'br1'))?.numbers).toHaveLength(2))
    await scanCharger(user)
    const charge = screen.getByRole('button', { name: /^Pay(?!ment)/ })
    await waitFor(() => expect(charge).toBeEnabled())
    await user.click(charge)
    const dialog = await screen.findByRole('dialog', { name: 'Payment' })
    await user.click(within(dialog).getByRole('button', { name: 'Complete sale' }))

    await screen.findByRole('dialog', { name: 'Sale completed' })
    const sent = api.createSale.mock.calls[0][0]
    const [queued] = await db.outbox.toArray()
    expect(queued.payload).toMatchObject({ id: sent.id, idempotency_key: sent.idempotency_key, offline: true })
  })

  it('scans an item, takes cash with change and shows the receipt', async () => {
    business.settings = { ...business.settings, documents_arabic: true }
    onTestFinished(() => {
      delete business.settings.documents_arabic
    })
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

    const charge = await screen.findByRole('button', { name: /^Pay(?!ment)/ })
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
    // With Arabic on documents, the printable copy is bilingual.
    expect(document.querySelector('.print-root')?.textContent).toContain('فاتورة ضريبية')
  })

  it('blocks cash without an open drawer and credit without a customer', async () => {
    api.openSession.mockResolvedValue(null)
    const user = userEvent.setup()
    renderPos()
    expect(await screen.findByText('Open the cash drawer to take cash payments.')).toBeInTheDocument()
    await scanCharger(user)
    const charge = screen.getByRole('button', { name: /^Pay(?!ment)/ })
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

  it('Enter on the payment screen completes the sale, even from a payment method button', async () => {
    api.openSession.mockResolvedValue(session)
    api.createSale.mockResolvedValue({
      id: 's1',
      invoice_number: 'INV-2026-000001',
      grand_total: '1.050',
      change: '0.000',
      replayed: false,
    })
    const user = userEvent.setup()
    renderPos()
    await scanCharger(user)
    await user.keyboard('{F4}')
    const pay = await screen.findByRole('dialog', { name: 'Payment' })
    within(pay).getByRole('radio', { name: 'Cash' }).focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(api.createSale).toHaveBeenCalledTimes(1))
  })

  it('quick buttons and keys: Alt+1 adds the item, F4 pays, F9 clears, F2 goes to search', async () => {
    api.openSession.mockResolvedValue(session)
    business.settings = { ...business.settings, pos_favourites: [{ sku: '6291041500213', label: 'Charger' }] }
    onTestFinished(() => {
      delete business.settings.pos_favourites
    })
    const user = userEvent.setup()
    renderPos()
    const buttons = await screen.findByRole('navigation', { name: 'Quick buttons' })
    await user.click(within(buttons).getByRole('button', { name: /Charger/ }))
    await screen.findByText('Charger 20W')
    await user.keyboard('{Alt>}1{/Alt}')
    await waitFor(() => expect(screen.getByRole('button', { name: /^Pay(?!ment)/ })).toHaveTextContent('2.100'))

    await user.keyboard('{F4}')
    const pay = await screen.findByRole('dialog', { name: 'Payment' })
    // The amount box has the focus, so the cashier can type the cash received straight away.
    expect(within(pay).getByLabelText('Cash received')).toHaveFocus()
    await user.click(within(pay).getByRole('button', { name: 'Cancel' }))

    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    onTestFinished(() => confirm.mockRestore())
    await user.keyboard('{F9}')
    await waitFor(() => expect(screen.queryByText('Charger 20W')).not.toBeInTheDocument())

    screen.getByRole('button', { name: /Charger/ }).focus()
    await user.keyboard('{F2}')
    expect(screen.getByRole('combobox')).toHaveFocus()
  })

  it('"3*" before a scan adds three of the item', async () => {
    api.openSession.mockResolvedValue(session)
    const user = userEvent.setup()
    renderPos()
    const box = await screen.findByRole('combobox')
    await user.type(box, '3*6291041500213{Enter}')
    await screen.findByText('Charger 20W')
    await waitFor(() => expect(screen.getByRole('button', { name: /^Pay(?!ment)/ })).toHaveTextContent('3.150'))
    expect(box).toHaveValue('')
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
    const charge = screen.getByRole('button', { name: /^Pay(?!ment)/ })
    await waitFor(() => expect(charge).toHaveTextContent('5.000'))
  })

  it('quick add: an item not in the catalog is created from the sales screen and sold', async () => {
    api.openSession.mockResolvedValue(session)
    api.quickAdd.mockResolvedValue({ id: 'p9', sku: 'ROSE-OUD' })
    const user = userEvent.setup()
    // Without the permission nothing is offered.
    const { unmount } = renderPos()
    await user.type(await screen.findByRole('combobox'), '6291234567894{Enter}')
    await screen.findByText('No product with this barcode or SKU.')
    expect(screen.queryByRole('button', { name: /as a new item/ })).not.toBeInTheDocument()
    unmount()

    perms.list = [...perms.list, 'product.quick_add']
    try {
      renderPos()
      // A scan that finds nothing opens the new-item form at once.
      await user.type(await screen.findByRole('combobox'), '6291234567894{Enter}')
      const form = await screen.findByRole('dialog', { name: 'New item' })
      // A scanned code goes into the barcode field.
      expect(within(form).getByLabelText(/Barcode/)).toHaveValue('6291234567894')
      await user.click(within(form).getByRole('button', { name: 'Add to sale' }))
      expect(within(form).getByText('Enter a name.')).toBeInTheDocument()
      await user.type(within(form).getByLabelText('Item name'), 'Rose Oud')
      await user.type(within(form).getByLabelText(/Selling price/), '12.5')
      await user.click(within(form).getByRole('button', { name: 'Add to sale' }))
      await screen.findByText('Rose Oud')
      expect(api.quickAdd).toHaveBeenCalledWith({
        business_id: 'biz',
        name_en: 'Rose Oud',
        name_ar: undefined,
        selling_price: '12.5',
        barcode: '6291234567894',
      })
      await waitFor(() => expect(screen.getByRole('button', { name: /^Pay(?!ment)/ })).toHaveTextContent('12.500'))
    } finally {
      perms.list = perms.list.filter((p) => p !== 'product.quick_add')
    }
  })

  it('offers an explicit credit sale and a way to choose the customer', async () => {
    api.openSession.mockResolvedValue(session)
    const user = userEvent.setup()
    renderPos()
    await scanCharger(user)
    const charge = screen.getByRole('button', { name: /^Pay(?!ment)/ })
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
    await user.type(discount, '10') // percent by default: 10% of 1.050
    await waitFor(() => expect(screen.getByRole('button', { name: /^Pay(?!ment)/ })).toHaveTextContent('0.945'))
    await user.click(screen.getByRole('button', { name: 'Discount: Enter the discount in OMR' }))
    expect(discount).toHaveValue('0.105')
    await user.clear(discount)
    await user.type(discount, '0.05')
    await waitFor(() => expect(screen.getByRole('button', { name: /^Pay(?!ment)/ })).toHaveTextContent('1.000'))
    localStorage.removeItem('pocketacc.discountMode')
    perms.list = perms.list.filter((p) => p !== 'sale.discount')
  })
})

describe('device limit', () => {
  it('a till that cannot register because every device place is taken does not sell, and says what to do', async () => {
    perms.deviceFull = true
    api.openSession.mockResolvedValue(session)
    const user = userEvent.setup()
    renderPos()
    expect(await screen.findByText(/already uses all the devices its plan allows/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'hello@pocketacc.app' })).toBeInTheDocument()
    await scanCharger(user)
    expect(screen.getByRole('button', { name: /^Pay(?!ment)/ })).toBeDisabled()
    expect(api.createSale).not.toHaveBeenCalled()
  })
})
