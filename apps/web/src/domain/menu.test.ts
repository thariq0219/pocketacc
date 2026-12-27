import { describe, expect, it } from 'vitest'
import {
  choiceProblems,
  chosenOptions,
  groupsFor,
  nameWithOptions,
  nextOrderNumber,
  optionsTotal,
  tillLetter,
  toggleOption,
  type MenuGroup,
} from './menu'

const opt = (id: string, price = '0', sort_order = 0, is_active = true) => ({
  id,
  name_en: id,
  name_ar: id === 'large' ? 'كبير' : null,
  price_delta: price,
  sort_order,
  is_active,
})
const size: MenuGroup = {
  id: 'size',
  name_en: 'Size',
  name_ar: null,
  min_select: 1,
  max_select: 1,
  sort_order: 0,
  is_active: true,
  options: [opt('regular', '0', 0), opt('large', '0.500', 1), opt('old', '1', 2, false)],
}
const extras: MenuGroup = {
  id: 'extras',
  name_en: 'Extras',
  name_ar: null,
  min_select: 0,
  max_select: 2,
  sort_order: 1,
  is_active: true,
  options: [opt('cheese', '0.200'), opt('egg', '0.250', 1), opt('chili', '0.100', 2)],
}
const off: MenuGroup = { ...extras, id: 'off', is_active: false }

describe('menu options', () => {
  it('offers a product its active groups and options, in order', () => {
    const g = groupsFor(
      'burger',
      [size, extras, off],
      [
        { product_id: 'burger', group_id: 'extras', sort_order: 1 },
        { product_id: 'burger', group_id: 'size', sort_order: 0 },
        { product_id: 'burger', group_id: 'off', sort_order: 2 },
        { product_id: 'cola', group_id: 'size', sort_order: 0 },
      ],
    )
    expect(g.map((x) => x.id)).toEqual(['size', 'extras'])
    expect(g[0].options.map((o) => o.id)).toEqual(['regular', 'large'])
    expect(groupsFor('fries', [size], [])).toEqual([])
  })

  it('a one-choice group swaps; a full group takes no more; tapping again removes', () => {
    let c = toggleOption([size, extras], new Set(), 'regular')
    c = toggleOption([size, extras], c, 'large')
    expect([...c]).toEqual(['large'])
    c = toggleOption([size, extras], c, 'cheese')
    c = toggleOption([size, extras], c, 'egg')
    c = toggleOption([size, extras], c, 'chili')
    expect([...c].sort()).toEqual(['cheese', 'egg', 'large'])
    c = toggleOption([size, extras], c, 'egg')
    expect([...c].sort()).toEqual(['cheese', 'large'])
    expect([...toggleOption([size], c, 'unknown')].sort()).toEqual(['cheese', 'large'])
  })

  it('reports groups out of range', () => {
    expect(choiceProblems([size, extras], new Set())).toEqual(['size'])
    expect(choiceProblems([size, extras], new Set(['large']))).toEqual([])
    expect(choiceProblems([size, extras], new Set(['large', 'cheese', 'egg', 'chili']))).toEqual(['extras'])
  })

  it('prices and names the choice like the server', () => {
    const chosen = chosenOptions([extras, size], new Set(['cheese', 'large']))
    expect(chosen.map((o) => o.id)).toEqual(['large', 'cheese'])
    expect(optionsTotal(chosen)).toBe('0.700')
    expect(optionsTotal([])).toBe('0.000')
    expect(nameWithOptions('Burger', chosen)).toBe('Burger (large, cheese)')
    expect(nameWithOptions('برجر', chosen, 'ar')).toBe('برجر (كبير، cheese)')
    expect(nameWithOptions('Cola', [])).toBe('Cola')
  })
})

describe('order numbers', () => {
  it('count per day, restart each day and after 999, with the till letter', () => {
    const a = nextOrderNumber(null, '2026-12-27', '')
    expect(a.number).toBe('1')
    const b = nextOrderNumber(a.counter, '2026-12-27', 'B')
    expect(b.number).toBe('B2')
    expect(nextOrderNumber(b.counter, '2026-12-28', '').number).toBe('1')
    expect(nextOrderNumber({ date: '2026-12-27', last: 999 }, '2026-12-27', '').number).toBe('1')
  })

  it('turns device codes into till letters', () => {
    expect(tillLetter('D01')).toBe('A')
    expect(tillLetter('D26')).toBe('Z')
    expect(tillLetter('D27')).toBe('27')
    expect(tillLetter(null)).toBe('')
    expect(tillLetter('X')).toBe('')
  })
})
