import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'

/** On a business address only invited staff create accounts; everyone else goes to the app address. */
const host = vi.hoisted(() => ({ sub: null as string | null, invite: null as string | null }))
vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('../app/AuthProvider', () => ({ useAuth: () => ({ session: null, profile: null, hostBusiness: null }) }))
vi.mock('../data/api/services', () => ({ authService: { signIn: vi.fn(), signUp: vi.fn() } }))
vi.mock('../lib/invite', () => ({ pendingInvite: () => host.invite }))
vi.mock('../lib/tenantHost', async (orig) => ({
  ...(await orig<typeof import('../lib/tenantHost')>()),
  hostSubdomain: () => host.sub,
}))

const { LoginPage, SignUpPage } = await import('./auth')
const show = (ui: React.ReactNode, state?: unknown) =>
  render(<MemoryRouter initialEntries={[{ pathname: '/', state }]}>{ui}</MemoryRouter>)

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
afterEach(cleanup)
beforeEach(() => {
  host.sub = null
  host.invite = null
})

describe('creating an account', () => {
  it('app.pocketacc.app: anyone signs up', () => {
    show(<LoginPage />)
    expect(screen.getByRole('link', { name: 'Create an account' })).toBeInTheDocument()
    cleanup()
    show(<SignUpPage />)
    expect(screen.getByLabelText('Full name')).toBeInTheDocument()
  })

  it('a business address sends new businesses to app.pocketacc.app', () => {
    host.sub = 'alufuq'
    show(<LoginPage />)
    expect(screen.queryByRole('link', { name: 'Create an account' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Register a new business/ })).toHaveAttribute(
      'href',
      'https://app.pocketacc.app/signup',
    )
    cleanup()
    show(<SignUpPage />)
    expect(screen.queryByLabelText('Full name')).not.toBeInTheDocument()
    expect(screen.getByText(/for staff invited by this business/)).toBeInTheDocument()
  })

  it('invited staff still create their account on the business address', () => {
    host.sub = 'alufuq'
    host.invite = 'tok'
    show(<SignUpPage />)
    expect(screen.getByLabelText('Full name')).toBeInTheDocument()
    cleanup()
    host.invite = null
    show(<SignUpPage />, { email: 'staff@example.test' })
    expect(screen.getByLabelText('Full name')).toBeInTheDocument()
  })
})
