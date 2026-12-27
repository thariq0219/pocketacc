import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { addCustomLine, emptyCart } from '../domain/cart'
import { CartLines } from './CartLines'

/** One-off proforma lines choose their VAT on the line; catalog lines never show it. */
beforeAll(async () => {
  await i18n.changeLanguage('en')
})
afterEach(cleanup)

const taxes = [
  { code: 'STD', kind: 'standard', name_en: 'Standard', name_ar: null, rate: '5', is_default: true },
  { code: 'ZERO', kind: 'zero', name_en: 'Zero rated', name_ar: null, rate: '0', is_default: false },
]
const cart = addCustomLine(
  emptyCart(),
  { name: 'Installation', quantity: '1', price: '10', tax_code: 'STD', price_includes_vat: true },
  'custom:1',
)

describe('CartLines VAT on one-off lines', () => {
  it('changes the rate and whether the price includes VAT', async () => {
    const onChange = vi.fn()
    render(<CartLines cart={cart} onChange={onChange} priced={null} canDiscount={false} vat={taxes} />)
    await userEvent.selectOptions(screen.getByLabelText('VAT'), 'ZERO')
    expect(onChange.mock.lastCall?.[0].lines[0]).toMatchObject({ tax_code: 'ZERO' })
    await userEvent.click(screen.getByLabelText('Price includes VAT'))
    expect(onChange.mock.lastCall?.[0].lines[0]).toMatchObject({ price_includes_vat: false })
  })

  it('shows no VAT choice without VAT rates (business not VAT registered)', () => {
    render(<CartLines cart={cart} onChange={vi.fn()} priced={null} canDiscount={false} />)
    expect(screen.queryByLabelText('VAT')).toBeNull()
  })
})
