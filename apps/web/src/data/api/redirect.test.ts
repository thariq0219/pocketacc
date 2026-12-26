import { describe, expect, it, vi } from 'vitest'

vi.mock('./supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
const { redirectBase } = await import('./services')

describe('links in account emails', () => {
  it('always open the shared app address on pocketacc.app, never a business address', () => {
    expect(redirectBase('alufuq.pocketacc.app')).toBe('https://app.pocketacc.app/')
    expect(redirectBase('app.pocketacc.app')).toBe('https://app.pocketacc.app/')
    expect(redirectBase('localhost')).toBe(`${window.location.origin}/`)
  })
})
