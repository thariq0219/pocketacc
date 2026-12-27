import { validSubdomain } from '../lib/tenantHost'
import { normalizeDigits } from './money'

/** The result of a check: the cleaned value, or the problems (message = key under `errors.*`). */
export type Parsed<T> = { success: true; data: T } | { success: false; error: { issues: { path: string[]; message: string }[] } }
export interface Schema<T> {
  safeParse(input: unknown): Parsed<T>
}
const ok = <T>(data: T): Parsed<T> => ({ success: true, data })
const fail = (message: string, path: string[] = []): Parsed<never> => ({ success: false, error: { issues: [{ path, message }] } })
const str = (v: unknown) => (typeof v === 'string' ? v : '')

/**
 * Client-side validation for UX only (plain functions: a validation library would add ~75 KB to every
 * page load). The database re-validates everything
 * (CHECK constraints + RPC checks). Messages are translation keys under `errors.*`.
 */

/** Normalize a phone to E.164. Bare 8-digit Omani numbers get +968. */
export function normalizeMobile(input: string, defaultCountryCode = '968'): string {
  const digits = normalizeDigits(input).replace(/[\s()-]/g, '')
  if (digits.startsWith('+')) return digits
  if (digits.startsWith('00')) return `+${digits.slice(2)}`
  if (/^[2479]\d{7}$/.test(digits)) return `+${defaultCountryCode}${digits}`
  return digits
}

const E164 = /^\+[1-9]\d{6,14}$/

export const mobileSchema: Schema<string> = {
  safeParse(input) {
    const v = str(input).trim()
    if (!v) return fail('required')
    const m = normalizeMobile(v)
    return E164.test(m) ? ok(m) : fail('invalid_mobile')
  },
}

/** A VAT number as stored: no spaces, upper case. */
export const normalizeVatNumber = (v: string) => normalizeDigits(v).replace(/\s/g, '').toUpperCase()

/** Oman: OM followed by 10 digits. Other GCC numbers: 5–20 letters and digits (the database checks the same). */
export const validVatNumber = (v: string) => /^[0-9A-Z]{5,20}$/.test(v) && (!v.startsWith('OM') || /^OM\d{10}$/.test(v))

/** The same rule as zod's email check (what the app used before). */
const EMAIL = /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/

export const emailSchema: Schema<string> = {
  safeParse(input) {
    const v = str(input).trim()
    if (!v) return fail('required')
    return EMAIL.test(v) && v.length <= 254 ? ok(v) : fail('invalid_email')
  },
}

export const passwordSchema: Schema<string> = {
  safeParse(input) {
    const v = str(input)
    return v.length >= 10 && /[A-Za-z]/.test(v) && /\d/.test(v) ? ok(v) : fail('weak_password')
  },
}

export const BUSINESS_TYPES = [
  'retail',
  'electronics',
  'mobile',
  'supermarket',
  'grocery',
  'spare_parts',
  'wholesale',
  'distributor',
  'other',
] as const
export type BusinessType = (typeof BUSINESS_TYPES)[number]

export interface BusinessRegistrationForm {
  name_en: string
  name_ar?: string
  business_type: BusinessType
  owner_name: string
  mobile: string
  email: string
  city?: string
  line1?: string
  cr_number?: string
  vat_registered: boolean
  vat_number?: string
  /** The business address, <subdomain>.pocketacc.app. */
  subdomain: string
}

/** Checks the whole registration form; every field's first problem is reported. */
export const businessRegistrationSchema: Schema<BusinessRegistrationForm> = {
  safeParse(input) {
    const f = (input ?? {}) as Record<string, unknown>
    const issues: { path: string[]; message: string }[] = []
    const problem = (key: string, message: string) => issues.push({ path: [key], message })
    const text = (key: string, min: number, max: number) => {
      const v = str(f[key]).trim()
      if (v.length < min || v.length > max) problem(key, 'required')
      return v
    }
    const optional = (key: string, re: RegExp, msg: string) => {
      const v = normalizeDigits(str(f[key]).trim())
      if (v !== '' && !re.test(v)) problem(key, msg)
      return v
    }
    const fromSchema = (key: string, schema: Schema<string>) => {
      const r = schema.safeParse(f[key])
      if (r.success) return r.data
      problem(key, r.error.issues[0]!.message)
      return ''
    }

    const business_type = f.business_type as BusinessType
    if (!BUSINESS_TYPES.includes(business_type)) problem('business_type', 'required')
    const vat_registered = f.vat_registered === true
    const data: BusinessRegistrationForm = {
      name_en: text('name_en', 2, 120),
      name_ar: text('name_ar', 0, 120),
      business_type,
      owner_name: text('owner_name', 2, 120),
      mobile: fromSchema('mobile', mobileSchema),
      email: fromSchema('email', emailSchema),
      city: text('city', 0, 80),
      line1: text('line1', 0, 200),
      cr_number: optional('cr_number', /^[0-9A-Za-z-]{3,20}$/, 'invalid_cr'),
      vat_registered,
      vat_number: optional('vat_number', /^[0-9A-Za-z]{5,20}$/, 'invalid_vat'),
      subdomain: str(f.subdomain).trim().toLowerCase(),
    }
    if (!validSubdomain(data.subdomain)) problem('subdomain', 'invalid_subdomain')
    if (vat_registered && !data.vat_number && !issues.some((i) => i.path[0] === 'vat_number')) problem('vat_number', 'required')
    return issues.length ? { success: false, error: { issues } } : ok(data)
  },
}
