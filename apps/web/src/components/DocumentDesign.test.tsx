import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'

/** Document design: the full-size preview window opens with the sample invoice and closes again. */
vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('../lib/pdf', () => ({ qrDataUrl: async () => null }))
vi.mock('../app/business', () => ({
  useBusiness: () => ({ businessId: 'biz', canWrite: () => true }),
  useBusinessLogo: () => ({ logo: null, loading: false }),
}))

import { DocumentDesignCard } from './DocumentDesign'

const profile = {
  id: 'biz',
  name_en: 'Gulf Mobiles',
  name_ar: null,
  legal_name: null,
  cr_number: null,
  vat_registered: false,
  vat_number: null,
  mobile: '+96891234567',
  email: 'shop@example.test',
  address: { city: 'Muscat' },
  timezone: 'Asia/Muscat',
  currency: 'OMR',
  settings: {},
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute('open')
    this.dispatchEvent(new Event('close'))
  }
})
afterEach(cleanup)

describe('document design preview', () => {
  it('opens the invoice full size and closes it', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DocumentDesignCard profile={profile} />
      </QueryClientProvider>,
    )
    const open = screen.getAllByRole('button', { name: 'Preview full size' })
    expect(open.length).toBeGreaterThan(0)
    await userEvent.click(open[0]!)
    const dialog = await screen.findByRole('dialog', { name: 'Invoice preview' })
    expect(within(dialog).getByText('INV-2026-000123')).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog', { name: 'Invoice preview' })).not.toBeInTheDocument()
  })
})
