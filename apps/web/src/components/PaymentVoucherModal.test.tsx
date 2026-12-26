import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'

/** Supplier payment voucher: number, supplier, amount, bill, signature lines; Arabic only when on. */
const state = vi.hoisted(() => ({ settings: {} as Record<string, unknown> }))
vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('./SalePrint', () => ({ PdfShareButton: () => null }))
vi.mock('../app/business', () => ({
  useBusiness: () => ({ businessId: 'biz' }),
  useBusinessLogo: () => ({ logo: null, loading: false }),
  useBusinessProfile: () => ({
    isPending: false,
    data: {
      id: 'biz',
      name_en: 'Gulf Mobiles',
      name_ar: 'الخليج',
      legal_name: null,
      cr_number: null,
      vat_registered: false,
      vat_number: null,
      mobile: '+96891234567',
      email: 'shop@example.test',
      address: { city: 'Muscat' },
      timezone: 'Asia/Muscat',
      currency: 'OMR',
      settings: state.settings,
    },
  }),
}))
vi.mock('../data/api/purchasing', () => ({
  purchasingService: {
    paymentVoucher: async () => ({
      id: 'y1',
      number: 'PV-2026-00007',
      paid_at: '2026-12-20',
      created_at: '2026-12-20T08:00:00Z',
      amount: 300,
      method: 'cheque',
      reference: 'CHQ 1182',
      notes: null,
      from_bill: false,
      supplier: { id: 's1', name: 'Al Noor Properties', mobile: null, vat_number: null },
      purchase: { number: 'PUR-2026-00004', supplier_invoice_no: 'R-12' },
      balance: '150.000',
    }),
  },
}))

const { PaymentVoucherModal } = await import('./PaymentVoucherModal')

const show = (justRecorded = false) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PaymentVoucherModal paymentId="y1" justRecorded={justRecorded} onClose={vi.fn()} />
    </QueryClientProvider>,
  )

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

describe('payment voucher', () => {
  it('prints the voucher in English with the bill and signature lines', async () => {
    show(true)
    expect(await screen.findByText('Payment PV-2026-00007 saved: 300.000 to Al Noor Properties.')).toBeInTheDocument()
    const doc = document.querySelector('.print-root')!.textContent!
    for (const s of [
      'Payment Voucher',
      'PV-2026-00007',
      '20/12/2026',
      'Al Noor Properties',
      'OMR 300.000',
      'Cheque',
      'CHQ 1182',
    ]) {
      expect(doc).toContain(s)
    }
    expect(doc).toContain('PUR-2026-00004')
    expect(doc).toContain('Still owed to supplier')
    expect(doc).toContain('Received by (name and signature)')
    expect(doc).not.toContain('سند صرف')
  })

  it('a reprint leaves out the balance; Arabic on documents adds Arabic', async () => {
    state.settings = { documents_arabic: true }
    show()
    expect(await screen.findByText('Payment voucher PV-2026-00007')).toBeInTheDocument()
    const doc = document.querySelector('.print-root')!.textContent!
    expect(doc).not.toContain('Still owed to supplier')
    expect(doc).toContain('سند صرف')
  })
})
