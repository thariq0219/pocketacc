import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { pendingInvite } from '../lib/invite'

/** A new staff member opens the invitation link before having an account. */
const state = vi.hoisted(() => ({ signedIn: false, preview: vi.fn(), accept: vi.fn(), signOut: vi.fn() }))
vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('../app/AuthProvider', () => ({
  useAuth: () => ({
    session: state.signedIn ? { user: { id: 'u1' } } : null,
    hostBusiness: null,
    refresh: vi.fn(async () => undefined),
    setActiveBusiness: vi.fn(),
    signOut: state.signOut,
  }),
}))
vi.mock('../app/layouts', () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  AuthLayout: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <>
      <h1>{title}</h1>
      {children}
    </>
  ),
}))
vi.mock('../data/api/services', () => ({
  businessService: { invitationPreview: state.preview, acceptInvitation: state.accept },
}))

const { AcceptInvitePage } = await import('./business')

function SignUpProbe() {
  const location = useLocation()
  return <p>sign-up for {(location.state as { email?: string }).email}</p>
}

const show = (path = '/invite?token=tok123') =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/invite" element={<AcceptInvitePage />} />
          <Route path="/signup" element={<SignUpProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
afterEach(cleanup)
beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  state.signedIn = false
  state.preview.mockResolvedValue({
    business_en: 'Bliss',
    business_ar: null,
    role: 'cashier',
    email: 'ali@example.test',
    state: 'open',
  })
})

describe('staff invitation', () => {
  it('signed out: explains the invitation and starts an account with the invited email', async () => {
    const user = userEvent.setup()
    show()
    expect(await screen.findByText(/You are invited to join Bliss on PocketAcc as Cashier/)).toBeInTheDocument()
    expect(screen.getByText(/Create your account with ali@example.test/)).toBeInTheDocument()
    // Remembered on the device, for after the email is confirmed.
    expect(pendingInvite()).toBe('tok123')
    await user.click(screen.getByRole('link', { name: 'Create my account' }))
    expect(await screen.findByText('sign-up for ali@example.test')).toBeInTheDocument()
  })

  it('signed in later without the link: joins with the remembered invitation and forgets it', async () => {
    localStorage.setItem('pocketacc.inviteToken', 'tok123')
    state.signedIn = true
    state.accept.mockResolvedValue('biz')
    show('/invite')
    expect(await screen.findByText('You have joined the business.')).toBeInTheDocument()
    expect(state.accept).toHaveBeenCalledWith('tok123')
    expect(pendingInvite()).toBeNull()
  })

  it('signed in with another email: keeps the invitation and offers to switch account', async () => {
    localStorage.setItem('pocketacc.inviteToken', 'tok123')
    state.signedIn = true
    state.accept.mockRejectedValue(new Error('app_error:invitation_email_mismatch'))
    const user = userEvent.setup()
    show('/invite')
    expect(await screen.findByText('Sign in with the email address the invitation was sent to.')).toBeInTheDocument()
    expect(pendingInvite()).toBe('tok123')
    await user.click(screen.getByRole('button', { name: 'Sign out and use the invited email' }))
    await waitFor(() => expect(state.signOut).toHaveBeenCalled())
  })

  it('a used invitation says so', async () => {
    state.preview.mockResolvedValue({
      business_en: 'Bliss',
      business_ar: null,
      role: 'cashier',
      email: 'a@b.c',
      state: 'accepted',
    })
    show()
    expect(await screen.findByText(/already used/)).toBeInTheDocument()
  })
})
