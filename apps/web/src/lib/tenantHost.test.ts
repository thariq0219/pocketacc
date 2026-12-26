import { describe, expect, it } from 'vitest'
import { decideAddress, hostSubdomain, isAppHost, suggestSubdomain, validSubdomain } from './tenantHost'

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

describe('which address a page belongs on', () => {
  const base = {
    path: '/pos',
    onAppHost: false,
    hostSubdomain: null as string | null,
    movedTo: null as string | null,
    hostBusinessId: null as string | null,
    signedIn: true,
    membershipsLoaded: true,
    memberIds: ['b1'],
    isPlatformAdmin: false,
    active: { business_id: 'b1', subdomain: null as string | null },
  }

  it('knows the shared address', () => {
    expect(isAppHost('app.pocketacc.app')).toBe(true)
    expect(isAppHost('thariq0219.github.io')).toBe(true)
    expect(isAppHost('bliss.pocketacc.app')).toBe(false)
    expect(isAppHost('localhost')).toBe(false)
  })

  it('the shared address does not open a business that has its own address', () => {
    const app = { ...base, onAppHost: true }
    expect(decideAddress(app)).toEqual({ kind: 'stay' })
    expect(decideAddress({ ...app, active: { business_id: 'b1', subdomain: 'bliss' } })).toEqual({
      kind: 'go',
      to: 'https://bliss.pocketacc.app/pos',
      businessId: 'b1',
      signOut: false,
    })
    // Choosing a business, the admin pages and signing in stay on the shared address.
    for (const path of ['/select-business', '/admin', '/login', '/onboarding'])
      expect(decideAddress({ ...app, path, active: { business_id: 'b1', subdomain: 'bliss' } }).kind).toBe('stay')
  })

  it('an old address signs out and forwards to the new one', () => {
    const old = { ...base, hostSubdomain: 'bliss', movedTo: 'bliss-oman' }
    expect(decideAddress(old)).toEqual({
      kind: 'go',
      to: 'https://bliss-oman.pocketacc.app/pos',
      businessId: 'b1',
      signOut: true,
    })
    expect(decideAddress({ ...old, signedIn: false, active: null })).toEqual({
      kind: 'go',
      to: 'https://bliss-oman.pocketacc.app/pos',
      businessId: null,
      signOut: false,
    })
    // Public invoice links are never moved.
    expect(decideAddress({ ...old, path: '/i/abc' }).kind).toBe('stay')
  })

  it("a business address is only for that business's people", () => {
    const at = { ...base, hostSubdomain: 'bliss', hostBusinessId: 'b2' }
    expect(decideAddress(at)).toEqual({ kind: 'not-member' })
    expect(decideAddress({ ...at, memberIds: ['b1', 'b2'] }).kind).toBe('stay')
    expect(decideAddress({ ...at, isPlatformAdmin: true }).kind).toBe('stay')
    expect(decideAddress({ ...at, path: '/invite' }).kind).toBe('stay')
    expect(decideAddress({ ...at, membershipsLoaded: false }).kind).toBe('stay')
  })
})
