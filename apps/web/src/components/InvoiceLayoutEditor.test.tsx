import { cleanup, fireEvent, render, screen } from '@testing-library/react'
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
  it('locks the VAT columns for VAT-registered businesses', async () => {
    setup(true)
    expect(screen.queryByLabelText(/^VAT/)).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /^Item table/ }))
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
    await user.click(screen.getByRole('button', { name: /^Text block/ }))
    await user.type(screen.getByLabelText(/Heading \(English\)/), 'B')
    expect(onChange.mock.lastCall?.[0].blocks[0]).toMatchObject({ title_en: 'B' })
    expect(screen.queryByLabelText(/Heading \(Arabic\)/)).toBeNull()
  })

  it('drags a block to another place', () => {
    const layout = { ...defaultLayout('classic'), blocks: [{ type: 'terms' }, { type: 'footer' }, { type: 'signature' }] }
    const onChange = setup(false, layout as InvoiceLayout)
    // Each block 50px high, stacked from y=0.
    document.querySelectorAll<HTMLElement>('[data-block]').forEach((el, i) => {
      el.getBoundingClientRect = () => ({
        top: i * 50,
        height: 50,
        bottom: i * 50 + 50,
        left: 0,
        right: 100,
        width: 100,
        x: 0,
        y: i * 50,
        toJSON: () => ({}),
      })
    })
    const handle = screen.getByRole('button', { name: 'Drag to move: Terms and notes' })
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientY: 10 })
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 140 })
    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 140 })
    expect(onChange.mock.lastCall?.[0].blocks).toEqual([{ type: 'footer' }, { type: 'signature' }, { type: 'terms' }])
  })

  it('selection follows the block it is on, and a new block opens', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    const layout = { ...defaultLayout('classic'), blocks: [{ type: 'terms' }, { type: 'footer' }] } as InvoiceLayout
    render(
      <InvoiceLayoutEditor
        layout={layout}
        onChange={vi.fn()}
        taxInvoice={false}
        arabic={false}
        selected="block-0"
        onSelect={onSelect}
      />,
    )
    await user.click(screen.getAllByRole('button', { name: 'Move down' })[0]!)
    expect(onSelect).toHaveBeenLastCalledWith('block-1')
    await user.click(screen.getByRole('button', { name: '+ Signature lines' }))
    expect(onSelect).toHaveBeenLastCalledWith('block-2')
    await user.click(screen.getAllByRole('button', { name: 'Remove' })[0]!)
    expect(onSelect).toHaveBeenLastCalledWith(null)
  })
})
