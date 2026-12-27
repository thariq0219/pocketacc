import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { defaultLayout, type InvoiceLayout } from '../domain/invoiceLayout'
import { InvoiceLayoutEditor } from './InvoiceLayoutEditor'

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
afterEach(cleanup)

const setup = (taxInvoice: boolean, layout: InvoiceLayout = defaultLayout('classic')) => {
  const onChange = vi.fn()
  render(<InvoiceLayoutEditor layout={layout} onChange={onChange} taxInvoice={taxInvoice} arabic={false} />)
  return onChange
}

describe('InvoiceLayoutEditor', () => {
  it('locks the VAT columns for VAT-registered businesses', () => {
    setup(true)
    expect(screen.getByLabelText(/^VAT/)).toBeDisabled()
    expect(screen.getByLabelText(/^Line number/)).toBeEnabled()
  })

  it('changes the header, adds and moves blocks', async () => {
    const user = userEvent.setup()
    const onChange = setup(false)
    await user.click(screen.getByRole('radio', { name: 'Logo on top' }))
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ header: 'stacked' }))
    await user.click(screen.getByRole('button', { name: '+ Signature lines' }))
    expect(onChange.mock.lastCall?.[0].blocks).toEqual([{ type: 'terms' }, { type: 'footer' }, { type: 'signature' }])
    await user.click(screen.getAllByRole('button', { name: 'Move down' })[0])
    expect(onChange.mock.lastCall?.[0].blocks).toEqual([{ type: 'footer' }, { type: 'terms' }])
    expect(screen.queryByRole('button', { name: '+ Terms and notes' })).toBeNull()
  })

  it('edits a text block', async () => {
    const user = userEvent.setup()
    const layout = {
      ...defaultLayout('classic'),
      blocks: [{ type: 'text', title_en: '', title_ar: '', body_en: '', body_ar: '' }],
    }
    const onChange = setup(false, layout as InvoiceLayout)
    await user.type(screen.getByLabelText(/Heading \(English\)/), 'B')
    expect(onChange.mock.lastCall?.[0].blocks[0]).toMatchObject({ title_en: 'B' })
    expect(screen.queryByLabelText(/Heading \(Arabic\)/)).toBeNull()
  })
})
