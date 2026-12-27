import type { Session } from '@supabase/supabase-js'
import { toAppError } from './errors'
import { supabase } from './supabaseClient'
import { pendingInvite } from '../../lib/invite'
import { APP_ORIGIN, ROOT_DOMAIN } from '../../lib/tenantHost'

// ---------------------------------------------------------------------------
// Types shared with the UI
// ---------------------------------------------------------------------------
export type BusinessStatus = 'pending_approval' | 'trial' | 'active' | 'rejected' | 'suspended'
export type Access = 'full' | 'read_only' | 'none'

export interface Membership {
  business_id: string
  name_en: string
  name_ar: string | null
  business_status: BusinessStatus
  role_code: string
  branch_ids: string[] | null
  access: Access
  /** Its own address (<subdomain>.pocketacc.app), if it has one. */
  subdomain?: string | null
  /** 'simple': typed daily sales and bills, no POS or stock. Set by the platform admin. */
  edition?: Edition
}

export type Edition = 'full' | 'simple' | 'restaurant'

export interface InvitationPreview {
  business_en: string
  business_ar: string | null
  role: string
  email: string
  state: 'open' | 'accepted' | 'revoked' | 'expired'
}

export interface Profile {
  id: string
  full_name: string
  mobile: string | null
  preferred_language: 'en' | 'ar'
  is_platform_admin: boolean
}

export interface BusinessRegistration {
  name_en: string
  name_ar?: string
  business_type: string
  owner_name: string
  mobile: string
  email: string
  address: { line1?: string; city?: string }
  cr_number?: string
  vat_registered: boolean
  vat_number?: string
  country_code: string
  subdomain?: string
}

export interface Subscription {
  status: string
  ends_at: string
  grace_days: number
  max_devices?: number
}

/** One business in the admin console: its current subscription, limits and usage. */
export interface AdminOverviewRow {
  business_id: string
  plan_code: string | null
  plan_name: string | null
  subscription_status: string | null
  state: SubscriptionState
  price: string | null
  starts_at: string | null
  ends_at: string | null
  grace_days: number | null
  max_users: number | null
  max_branches: number | null
  max_devices: number | null
  users_used: number
  branches_used: number
  devices_used: number
  last_activity: string | null
}

export type SubscriptionState = 'none' | 'trial' | 'active' | 'grace' | 'expired'

export interface NewCustomerBusiness {
  name_en: string
  owner_name: string
  mobile: string
  email: string
  subdomain?: string
  edition: Edition
}

export interface AdminBusinessRow {
  id: string
  name_en: string
  name_ar: string | null
  owner_name: string
  mobile: string
  email: string
  business_type: string
  status: BusinessStatus
  created_at: string
  cr_number: string | null
  subdomain: string | null
  edition: Edition
}

/**
 * Where links in account emails (confirm sign-up, reset password) open. On pocketacc.app always the
 * shared app address: an account belongs to no business, and a link to the business address the form
 * happened to be opened on confuses people. After sign-in the app moves to the right address.
 */
export function redirectBase(hostname: string = window.location.hostname): string {
  if (hostname === ROOT_DOMAIN || hostname.endsWith(`.${ROOT_DOMAIN}`)) return `${APP_ORIGIN}/`
  return `${window.location.origin}${import.meta.env.BASE_URL}`
}

export async function unwrap<R extends { data: unknown; error: unknown }>(p: PromiseLike<R>): Promise<R['data']> {
  const { data, error } = await p
  if (error) throw toAppError(error)
  return data
}

// ---------------------------------------------------------------------------
// AuthService
// ---------------------------------------------------------------------------
export const authService = {
  async getSession(): Promise<Session | null> {
    const { data, error } = await supabase.auth.getSession()
    if (data.session) return data.session
    // Offline with an expired access token: supabase-js keeps the stored session (it cannot be
    // refreshed yet). Use it so the till opens; nothing reaches the server until it is refreshed.
    if (!navigator.onLine || error?.name === 'AuthRetryableFetchError') return storedSession()
    return null
  },

  onChange(cb: (session: Session | null) => void): () => void {
    const { data } = supabase.auth.onAuthStateChange((_event, session) => cb(session))
    return () => data.subscription.unsubscribe()
  },

  async signIn(email: string, password: string) {
    await unwrap(supabase.auth.signInWithPassword({ email: email.trim(), password }))
  },

  async signUp(input: { email: string; password: string; fullName: string; mobile?: string; language: 'en' | 'ar' }) {
    const invite = pendingInvite()
    await unwrap(
      supabase.auth.signUp({
        email: input.email.trim(),
        password: input.password,
        options: {
          // The confirmation link goes on to the next step: joining the business that sent an
          // invitation, or registering a new business. The invitation travels in the link, since
          // the email may open in another browser that does not have it.
          emailRedirectTo: `${redirectBase()}${invite ? `invite?token=${encodeURIComponent(invite)}` : 'onboarding'}`,
          data: { full_name: input.fullName.trim(), mobile: input.mobile, preferred_language: input.language },
        },
      }),
    )
  },

  async requestPasswordReset(email: string) {
    await unwrap(supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: `${redirectBase()}reset-password` }))
  },

  async updatePassword(password: string) {
    await unwrap(supabase.auth.updateUser({ password }))
  },

  async signOut() {
    await supabase.auth.signOut({ scope: 'local' })
  },
}

// ---------------------------------------------------------------------------
// BusinessService (DataGateway for tenancy)
// ---------------------------------------------------------------------------
export const businessService = {
  async myProfile(userId: string): Promise<Profile | null> {
    return unwrap(
      supabase
        .from('profiles')
        .select('id, full_name, mobile, preferred_language, is_platform_admin')
        .eq('id', userId)
        .maybeSingle(),
    )
  },

  async myMemberships(): Promise<Membership[]> {
    return (await unwrap(supabase.rpc('my_memberships'))) ?? []
  },

  async myPermissions(businessId: string): Promise<string[]> {
    return (await unwrap(supabase.rpc('my_permissions', { p_business: businessId }))) ?? []
  },

  async currentSubscription(businessId: string): Promise<Subscription | null> {
    return unwrap(
      supabase
        .from('subscriptions')
        .select('status, ends_at, grace_days, max_devices')
        .eq('business_id', businessId)
        .eq('is_current', true)
        .maybeSingle(),
    )
  },

  /** Whether an address is free, before the business exists. */
  async subdomainFree(subdomain: string): Promise<'ok' | 'invalid' | 'reserved' | 'taken'> {
    return unwrap(supabase.rpc('subdomain_free', { p_subdomain: subdomain }))
  },

  async register(input: BusinessRegistration): Promise<string> {
    return unwrap(supabase.rpc('register_business', { p_business: input }))
  },

  /** Who invites and as what; works signed out (the link itself is the secret). */
  async invitationPreview(token: string): Promise<InvitationPreview | null> {
    return unwrap(supabase.rpc('invitation_preview', { p_token: token }))
  },

  async acceptInvitation(token: string): Promise<string> {
    return unwrap(supabase.rpc('accept_invitation', { p_token: token }))
  },
}

// ---------------------------------------------------------------------------
// AdminService (Super Admin; every call is re-checked server-side)
// ---------------------------------------------------------------------------
export const adminService = {
  async listBusinesses(status?: BusinessStatus): Promise<AdminBusinessRow[]> {
    let q = supabase
      .from('businesses')
      .select('id, name_en, name_ar, owner_name, mobile, email, business_type, status, created_at, cr_number, subdomain, edition')
      .order('created_at', { ascending: false })
      .limit(200)
    if (status) q = q.eq('status', status)
    return ((await unwrap(q)) ?? []) as AdminBusinessRow[]
  },

  /** Every business's subscription, limits and usage (platform admin only). */
  async overview(): Promise<AdminOverviewRow[]> {
    return ((await unwrap(supabase.rpc('admin_business_overview'))) ?? []) as AdminOverviewRow[]
  },

  async setLimits(businessId: string, users: number, branches: number, devices: number) {
    await unwrap(
      supabase.rpc('admin_set_limits', {
        p_business: businessId,
        p_max_users: users,
        p_max_branches: branches,
        p_max_devices: devices,
      }),
    )
  },

  /** More trial days, counted from the trial's end (or today if it already ended). Returns the new end. */
  async extendTrial(businessId: string, days: number): Promise<string> {
    return unwrap(supabase.rpc('admin_extend_trial', { p_business: businessId, p_days: days }))
  },

  /** Registers a business for a customer, on a trial. The token is for the owner's invitation link, shown once. */
  async createBusiness(p: NewCustomerBusiness): Promise<{ id: string; token: string }> {
    return unwrap(supabase.rpc('admin_create_business', { p }))
  },

  /** A subscription on the standard plan (free during the pilot); renews an active one. Returns the end date. */
  async activate(businessId: string, days: number): Promise<string> {
    return unwrap(supabase.rpc('admin_activate_business', { p_business: businessId, p_days: days }))
  },

  async setEdition(businessId: string, edition: Edition) {
    await unwrap(supabase.rpc('admin_set_edition', { p_business: businessId, p_edition: edition }))
  },

  async setStatus(businessId: string, status: BusinessStatus, reason?: string) {
    await unwrap(
      supabase.rpc('admin_set_business_status', { p_business: businessId, p_status: status, p_reason: reason ?? null }),
    )
  },
}

/** The session supabase-js saved in this browser (used only while offline). */
function storedSession(): Session | null {
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key || !/^sb-.+-auth-token$/.test(key)) continue
    try {
      const s = JSON.parse(localStorage.getItem(key) ?? 'null') as Session | null
      if (s?.access_token && s.user?.id) return s
    } catch {
      // not a session
    }
  }
  return null
}
