import { beforeEach, describe, expect, it, vi } from 'vitest'

const signUp = vi.hoisted(() => vi.fn(async () => ({ data: {}, error: null })))
vi.mock('./supabaseClient', () => ({ supabase: { auth: { signUp } }, isBackendConfigured: true }))
const { authService, redirectBase } = await import('./services')

const register = () => authService.signUp({ email: 'a@example.test', password: 'x', fullName: 'A B', language: 'en' })
const target = () =>
  (signUp.mock.calls.at(-1) as unknown as [{ options: { emailRedirectTo: string } }])[0].options.emailRedirectTo

beforeEach(() => {
  signUp.mockClear()
  localStorage.clear()
})

describe('links in account emails', () => {
  it('always open the shared app address on pocketacc.app, never a business address', () => {
    expect(redirectBase('alufuq.pocketacc.app')).toBe('https://app.pocketacc.app/')
    expect(redirectBase('app.pocketacc.app')).toBe('https://app.pocketacc.app/')
    expect(redirectBase('localhost')).toBe(`${window.location.origin}/`)
  })

  it('the sign-up confirmation opens business registration, or the invitation being accepted', async () => {
    await register()
    expect(target()).toMatch(/\/onboarding$/)
    localStorage.setItem('pocketacc.inviteToken', 'tok')
    await register()
    // The token travels in the link: the email may open in a browser that never saw the invitation.
    expect(target()).toMatch(/\/invite\?token=tok$/)
  })
})
