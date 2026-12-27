import { describe, expect, it } from 'vitest'
import { splitForPhone, type NavItem } from './phoneNav'

const item = (to: string): NavItem => ({ to, label: to, end: to === '/' })
const paths = (l: NavItem[]) => l.map((i) => i.to)

describe('splitForPhone', () => {
  it('Simple accounts: home, daily sales, bills and reports at the bottom; the rest under More', () => {
    const items = ['/', '/daily-sales', '/bills', '/reports', '/suppliers', '/team', '/settings'].map(item)
    const { tabs, more } = splitForPhone(items, true)
    expect(paths(tabs)).toEqual(['/', '/daily-sales', '/bills', '/reports'])
    expect(paths(more)).toEqual(['/suppliers', '/team', '/settings'])
  })

  it('Full: the till and sales first; a cashier without the overview gets stock instead', () => {
    const owner = ['/', '/overview', '/pos', '/sales', '/bills', '/reports', '/products', '/stock'].map(item)
    expect(paths(splitForPhone(owner, false).tabs)).toEqual(['/', '/pos', '/sales', '/overview'])
    const cashier = ['/', '/pos', '/sales', '/products', '/stock'].map(item)
    const split = splitForPhone(cashier, false)
    expect(paths(split.tabs)).toEqual(['/', '/pos', '/sales', '/stock'])
    expect(paths(split.more)).toEqual(['/products'])
  })
})
