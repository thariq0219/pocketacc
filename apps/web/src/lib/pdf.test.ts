import { describe, expect, it } from 'vitest'
import { pageStarts } from './pdf'

describe('pageStarts', () => {
  it('one page when everything fits', () => {
    expect(pageStarts(900, 1000, [100, 500])).toEqual([0])
  })

  it('breaks at the last row edge that fits instead of cutting through a row', () => {
    // rows end every 300 px; a page holds 1000 px → pages start at 900 and 1800
    const rows = Array.from({ length: 9 }, (_, i) => (i + 1) * 300)
    expect(pageStarts(2700, 1000, rows)).toEqual([0, 900, 1800])
  })

  it('cuts at the full height when no edge keeps the page at least half full', () => {
    expect(pageStarts(2500, 1000, [200, 2400])).toEqual([0, 1000, 2000])
  })

  it('ignores duplicate and unsorted edges', () => {
    expect(pageStarts(1500, 1000, [950, 600, 950, 600.4])).toEqual([0, 950])
  })
})
