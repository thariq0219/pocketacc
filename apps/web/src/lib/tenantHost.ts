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
