import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import type { MenuGroup } from '../domain/menu'
import type { CachedItem } from '../lib/offline/db'

/** The options window: a required choice, extras up to a maximum, a note, the price. */
vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('../app/business', () => ({ useLocalName: () => (en: string) => en }))

const { OptionsModal, OrderTypeBar } = await import('./RestaurantMenu')

beforeAll(async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open')
  }
  await i18n.changeLanguage('en')
})
afterEach(cleanup)

const opt = (id: string, price: string, sort_order: number) => ({
  id,
  name_en: id,
  name_ar: null,
  price_delta: price,
  sort_order,
  is_active: true,
})
const groups: MenuGroup[] = [
  {
    id: 'size',
    name_en: 'Size',
    name_ar: null,
    min_select: 1,
    max_select: 1,
    sort_order: 0,
    is_active: true,
    options: [opt('Regular', '0', 0), opt('Large', '0.500', 1)],
  },
  {
    id: 'extras',
    name_en: 'Extras',
    name_ar: null,
    min_select: 0,
    max_select: 2,
    sort_order: 1,
    is_active: true,
    options: [opt('Cheese', '0.200', 0), opt('Egg', '0.250', 1)],
  },
]
const burger = {
  key: 'k',
  product_id: 'burger',
  variant_id: null,
  sku: 'BRG',
  name_en: 'Burger',
  selling_price: '1.500',
  open_price: false,
} as CachedItem

describe('restaurant till', () => {
  it('needs the required option, adds extras and the note, and shows the price', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    render(<OptionsModal label="Burger" item={burger} groups={groups} onClose={() => {}} onConfirm={onConfirm} />)
    const add = screen.getByRole('button', { name: 'Add' })
    expect(add).toBeDisabled()
    await user.click(screen.getByRole('button', { name: /Large/ }))
    await user.click(screen.getByRole('button', { name: /Cheese/ }))
    await user.type(screen.getByLabelText(/Note for the kitchen/), 'no onion')
    expect(document.body.textContent).toContain('2.200')
    await user.click(add)
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'Burger (Large, Cheese)', note: 'no onion', price: '2.200' }),
    )
    expect(onConfirm.mock.calls[0][0].modifiers.map((m: { id: string }) => m.id)).toEqual(['Large', 'Cheese'])
  })

  it('asks for car details only for car orders', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const { rerender } = render(<OrderTypeBar value={{ type: 'takeaway', ref: '' }} onChange={onChange} />)
    expect(screen.queryByLabelText('Car details')).not.toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: 'Car' }))
    expect(onChange).toHaveBeenCalledWith({ type: 'car', ref: '' })
    rerender(<OrderTypeBar value={{ type: 'car', ref: '' }} onChange={onChange} />)
    expect(screen.getByLabelText('Car details')).toBeInTheDocument()
  })
})
