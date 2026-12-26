import { describe, expect, it } from 'vitest'
import { hostSubdomain, suggestSubdomain, validSubdomain } from './tenantHost'

describe('business addresses', () => {
  it('reads the business name from the host', () => {
    expect(hostSubdomain('bliss.pocketacc.app')).toBe('bliss')
    expect(hostSubdomain('BLISS.PocketAcc.app')).toBe('bliss')
    for (const h of [
      'app.pocketacc.app',
      'inv.pocketacc.app',
      'www.pocketacc.app',
      'pocketacc.app',
      'a.b.pocketacc.app',
      'localhost',
      'thariq0219.github.io',
      'bliss.pocketacc.app.evil.com',
    ])
      expect(hostSubdomain(h)).toBeNull()
  })
  it('validates and suggests names', () => {
    expect(validSubdomain('bliss')).toBe(true)
    expect(validSubdomain('gulf-mobiles-2')).toBe(true)
    for (const bad of ['ab', '-x1', 'x1-', 'a--b', 'my_shop', 'a'.repeat(31)]) expect(validSubdomain(bad)).toBe(false)
    expect(suggestSubdomain('Bliss Perfumes L.L.C.')).toBe('bliss-perfumes-l-l-c')
    expect(suggestSubdomain('  الخليج Mobiles!! ')).toBe('mobiles')
  })
})
