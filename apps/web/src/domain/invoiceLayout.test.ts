import { describe, expect, it } from 'vitest'
import {
  addableBlocks,
  addBlock,
  blocksProblem,
  cleanLayout,
  defaultLayout,
  emptyTextBlock,
  moveBlock,
  printedColumns,
  removeBlock,
  safeLayout,
  updateBlock,
  type LayoutBlock,
  asSection,
  reorderBlock,
  selectionAfterMove,
  selectionAfterRemove,
} from './invoiceLayout'

const base = () => defaultLayout('classic')

describe('defaultLayout', () => {
  it('follows the design', () => {
    expect(defaultLayout('classic').header).toBe('split')
    expect(defaultLayout('modern').header).toBe('split')
    expect(defaultLayout('minimal').header).toBe('centered')
    expect(defaultLayout('classic').columns.sku).toBe(false)
    expect(defaultLayout('classic', true).columns.sku).toBe(true)
    expect(base().blocks).toEqual([{ type: 'terms' }, { type: 'footer' }])
  })
})

describe('safeLayout', () => {
  it('accepts a valid layout', () => {
    const l = { ...base(), blocks: [...base().blocks, { type: 'signature' }, emptyTextBlock()] }
    expect(safeLayout(l)).toEqual(l)
  })

  it('rejects anything else', () => {
    const bad: unknown[] = [
      null,
      'x',
      [],
      { ...base(), extra: 1 },
      { ...base(), header: 'left' },
      { ...base(), logo: 'xl' },
      { ...base(), text: 1 },
      { ...base(), seller: { ...base().seller, cr: 'yes' } },
      { ...base(), seller: { legal_name: true } },
      { ...base(), columns: [] },
      { ...base(), blocks: {} },
      { ...base(), blocks: [{ type: 'image' }] },
      { ...base(), blocks: ['terms'] },
      { ...base(), blocks: [{ type: 'terms', x: 1 }] },
      { ...base(), blocks: [{ ...emptyTextBlock(), title_en: 'x'.repeat(61) }] },
      { ...base(), blocks: [{ ...emptyTextBlock(), body_ar: 'x'.repeat(601) }] },
      { ...base(), blocks: [{ type: 'text', title_en: '', title_ar: '', body_en: '' }] },
      { ...base(), blocks: [{ type: 'terms' }, { type: 'terms' }] },
    ]
    for (const v of bad) expect(safeLayout(v)).toBeNull()
  })
})

describe('blocksProblem', () => {
  it('limits blocks', () => {
    const t = Array.from({ length: 5 }, emptyTextBlock)
    expect(blocksProblem(t)).toBe('too_many_text')
    const nine: LayoutBlock[] = [{ type: 'terms' }, { type: 'footer' }, { type: 'signature' }, ...t.slice(0, 4), ...t.slice(0, 2)]
    expect(blocksProblem(nine)).toBe('too_many')
    expect(blocksProblem([{ type: 'signature' }, { type: 'signature' }])).toBe('duplicate')
    expect(blocksProblem([])).toBeNull()
  })
})

describe('printedColumns', () => {
  it('keeps VAT columns on tax invoices', () => {
    const l = { ...base(), columns: { no: false, sku: false, unit_price: false, discount: false, net: false, vat: false } }
    expect(printedColumns(l, false)).toEqual(l.columns)
    expect(printedColumns(l, true)).toEqual({ ...l.columns, unit_price: true, net: true, vat: true })
    expect(l.columns.vat).toBe(false)
  })
})

describe('block editing', () => {
  it('adds only what is allowed', () => {
    const b = base().blocks
    expect(addableBlocks(b)).toEqual(['signature', 'text'])
    expect(addBlock(b, 'terms')).toBe(b)
    expect(addBlock(b, 'signature')).toEqual([...b, { type: 'signature' }])
    expect(addBlock(b, 'text')).toEqual([...b, emptyTextBlock()])
  })

  it('moves, removes and updates', () => {
    const b: LayoutBlock[] = [{ type: 'terms' }, emptyTextBlock(), { type: 'footer' }]
    expect(moveBlock(b, 0, 1).map((x) => x.type)).toEqual(['text', 'terms', 'footer'])
    expect(moveBlock(b, 2, -1).map((x) => x.type)).toEqual(['terms', 'footer', 'text'])
    expect(moveBlock(b, 0, -1)).toBe(b)
    expect(moveBlock(b, 2, 1)).toBe(b)
    expect(moveBlock(b, 5, -1)).toBe(b)
    expect(removeBlock(b, 1).map((x) => x.type)).toEqual(['terms', 'footer'])
    const u = updateBlock(b, 1, { title_en: 'Bank' })
    expect(u[1]).toMatchObject({ title_en: 'Bank' })
    expect(updateBlock(b, 0, { title_en: 'x' })[0]).toEqual({ type: 'terms' })
  })

  it('cleans text blocks before saving', () => {
    const l = {
      ...base(),
      blocks: [
        { type: 'terms' } as LayoutBlock,
        { ...emptyTextBlock(), title_en: '  Bank  ', body_en: ' IBAN ' } as LayoutBlock,
        { ...emptyTextBlock(), body_ar: '   ' } as LayoutBlock,
      ],
    }
    const c = cleanLayout(l)
    expect(c.blocks).toEqual([{ type: 'terms' }, { ...emptyTextBlock(), title_en: 'Bank', body_en: 'IBAN' }])
  })
})

describe('designer helpers', () => {
  const T = (n: string): LayoutBlock => ({ type: 'text', title_en: n, title_ar: '', body_en: '', body_ar: '' })
  const names = (bs: LayoutBlock[]) => bs.map((b) => (b.type === 'text' ? b.title_en : b.type))
  const bs = [T('a'), T('b'), T('c'), T('d')]

  it('moves a block to any place', () => {
    expect(names(reorderBlock(bs, 0, 2))).toEqual(['b', 'c', 'a', 'd'])
    expect(names(reorderBlock(bs, 3, 0))).toEqual(['d', 'a', 'b', 'c'])
    expect(reorderBlock(bs, 1, 1)).toBe(bs)
    expect(reorderBlock(bs, -1, 2)).toBe(bs)
    expect(reorderBlock(bs, 1, 4)).toBe(bs)
  })

  it('keeps the selection on the same block when blocks move', () => {
    expect(selectionAfterMove('block-0', 0, 2)).toBe('block-2')
    expect(selectionAfterMove('block-2', 0, 2)).toBe('block-1')
    expect(selectionAfterMove('block-1', 3, 0)).toBe('block-2')
    expect(selectionAfterMove('block-3', 0, 1)).toBe('block-3')
    expect(selectionAfterMove('header', 0, 2)).toBe('header')
    expect(selectionAfterMove(null, 0, 2)).toBeNull()
  })

  it('updates the selection when a block is removed', () => {
    expect(selectionAfterRemove('block-1', 1)).toBeNull()
    expect(selectionAfterRemove('block-2', 1)).toBe('block-1')
    expect(selectionAfterRemove('block-0', 1)).toBe('block-0')
    expect(selectionAfterRemove('items', 0)).toBe('items')
  })

  it('accepts only sections the page has', () => {
    expect(asSection('header', 0)).toBe('header')
    expect(asSection('block-1', 2)).toBe('block-1')
    expect(asSection('block-2', 2)).toBeNull()
    expect(asSection('nope', 2)).toBeNull()
    expect(asSection(null, 2)).toBeNull()
  })
})
