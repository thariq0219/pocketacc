/**
 * Business addresses: <name>.pocketacc.app (see migration 22). The address brands the sign-in
 * page and selects the business after sign-in; it never grants access (RLS does that).
 */
export const ROOT_DOMAIN = 'pocketacc.app'

/** Our own hosts: never a business. */
const OWN = new Set(['app', 'inv', 'www'])

/** The business name in the current address, or null (app.pocketacc.app, localhost, GitHub Pages …). */
export function hostSubdomain(hostname: string = window.location.hostname): string | null {
  const host = hostname.toLowerCase()
  if (!host.endsWith(`.${ROOT_DOMAIN}`)) return null
  const label = host.slice(0, -(ROOT_DOMAIN.length + 1))
  if (!label || label.includes('.') || OWN.has(label)) return null
  return label
}

export const businessAddress = (subdomain: string) => `https://${subdomain}.${ROOT_DOMAIN}`

/** Same rule as the database: 3–30 of a-z, 0-9 and "-", not at either end, no "--". */
export const SUBDOMAIN_RULE = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/
export const validSubdomain = (s: string) => SUBDOMAIN_RULE.test(s) && !s.includes('--')

/** Suggest an address from a business name, e.g. "Bliss Perfumes LLC" → "bliss-perfumes-llc". */
export function suggestSubdomain(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 30)
    .replace(/-+$/, '')
}

/** The shared address (no business of its own): app.pocketacc.app and the older GitHub Pages copy. */
export const APP_ORIGIN = `https://app.${ROOT_DOMAIN}`
export function isAppHost(hostname: string = window.location.hostname): boolean {
  const host = hostname.toLowerCase()
  return host === `app.${ROOT_DOMAIN}` || host.endsWith('.github.io')
}

/** Pages that work on any address (signing in, invitations, public invoices). */
const ANYWHERE = ['/login', '/signup', '/check-email', '/forgot-password', '/reset-password', '/invite', '/i/']
/** On the shared address these stay open even when the business has its own address. */
const SHARED_ONLY = ['/admin', '/select-business', '/onboarding']

const startsWithAny = (path: string, list: string[]) =>
  list.some((p) => path === p || path.startsWith(p.endsWith('/') ? p : `${p}/`))

export type AddressDecision =
  | { kind: 'stay' }
  /** Leave for another address (signOut: end this address's session first). */
  | { kind: 'go'; to: string; businessId: string | null; signOut: boolean }
  /** Signed in at a business address the user does not belong to. */
  | { kind: 'not-member' }

/**
 * Where this page belongs (migration 23):
 * - an old business address forwards to the new one and signs this address out;
 * - the shared address does not open a business that has its own address;
 * - a business address is only for that business's people (RLS still decides what they see).
 */
export function decideAddress(input: {
  path: string
  onAppHost: boolean
  hostSubdomain: string | null
  movedTo: string | null
  hostBusinessId: string | null
  signedIn: boolean
  membershipsLoaded: boolean
  memberIds: string[]
  isPlatformAdmin: boolean
  active: { business_id: string; subdomain?: string | null } | null
}): AddressDecision {
  const { path } = input
  if (path.startsWith('/i/')) return { kind: 'stay' }
  if (input.hostSubdomain && input.movedTo) {
    return {
      kind: 'go',
      to: `${businessAddress(input.movedTo)}${path}`,
      businessId: input.active?.business_id ?? null,
      signOut: input.signedIn,
    }
  }
  if (!input.signedIn || !input.membershipsLoaded || startsWithAny(path, ANYWHERE)) return { kind: 'stay' }
  if (input.onAppHost) {
    const sub = input.active?.subdomain
    if (sub && !startsWithAny(path, SHARED_ONLY)) {
      return { kind: 'go', to: `${businessAddress(sub)}${path}`, businessId: input.active!.business_id, signOut: false }
    }
    return { kind: 'stay' }
  }
  if (input.hostSubdomain && input.hostBusinessId && !input.isPlatformAdmin && !input.memberIds.includes(input.hostBusinessId)) {
    return { kind: 'not-member' }
  }
  return { kind: 'stay' }
}

/** Full page load at another address (its own session and saved data). */
export function leaveTo(url: string) {
  window.location.replace(url)
}
