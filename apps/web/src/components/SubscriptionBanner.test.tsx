import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'

/** The owner is told before the trial or subscription ends; everyone sees read-only. */
const state = vi.hoisted(() => ({ active: null as Record<string, unknown> | null, sub: vi.fn() }))

vi.mock('../data/api/supabaseClient', () => ({ supabase: {}, isBackendConfigured: true }))
vi.mock('../app/AuthProvider', () => ({ useAuth: () => ({ active: state.active }) }))
vi.mock('../data/api/services', () => ({ businessService: { currentSubscription: state.sub } }))

const { SubscriptionBanner } = await import('./SubscriptionBanner')

const day = 86_400_000
const member = (role_code: string, access = 'full') => ({ business_id: 'b1', role_code, access })

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
afterEach(cleanup)
beforeEach(() => state.sub.mockReset())

describe('SubscriptionBanner', () => {
  it('warns the owner in the last two weeks of a trial', async () => {
    state.active = member('owner')
    state.sub.mockResolvedValue({ status: 'trial', ends_at: new Date(Date.now() + 3 * day).toISOString(), grace_days: 0 })
    render(<SubscriptionBanner />)
    expect(await screen.findByText(/Your trial ends on/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'hello@pocketacc.app' })).toBeInTheDocument()
  })

  it('in the grace days, says when it becomes read-only', async () => {
    state.active = member('owner')
    state.sub.mockResolvedValue({ status: 'active', ends_at: new Date(Date.now() - day).toISOString(), grace_days: 7 })
    render(<SubscriptionBanner />)
    expect(await screen.findByText(/this business becomes read-only/)).toBeInTheDocument()
  })

  it('stays quiet with time left, and for staff', async () => {
    state.active = member('owner')
    state.sub.mockResolvedValue({ status: 'active', ends_at: new Date(Date.now() + 60 * day).toISOString(), grace_days: 7 })
    const { container } = render(<SubscriptionBanner />)
    await vi.waitFor(() => expect(state.sub).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
    cleanup()

    state.active = member('cashier')
    render(<SubscriptionBanner />)
    expect(state.sub).toHaveBeenCalledTimes(1)
  })

  it('shows read-only to everyone in the business', () => {
    state.active = member('cashier', 'read_only')
    render(<SubscriptionBanner />)
    expect(screen.getByText(/read-only mode/)).toBeInTheDocument()
  })
})
