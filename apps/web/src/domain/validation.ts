import { z } from 'zod'
import { validSubdomain } from '../lib/tenantHost'
import { normalizeDigits } from './money'

/**
 * Client-side validation for UX only. The database re-validates everything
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

export const mobileSchema = z
  .string()
  .trim()
  .min(1, 'required')
  .transform((v) => normalizeMobile(v))
  .refine((v) => E164.test(v), 'invalid_mobile')

/** A VAT number as stored: no spaces, upper case. */
export const normalizeVatNumber = (v: string) => normalizeDigits(v).replace(/\s/g, '').toUpperCase()

/** Oman: OM followed by 10 digits. Other GCC numbers: 5–20 letters and digits (the database checks the same). */
export const validVatNumber = (v: string) => /^[0-9A-Z]{5,20}$/.test(v) && (!v.startsWith('OM') || /^OM\d{10}$/.test(v))

export const emailSchema = z.string().trim().min(1, 'required').email('invalid_email').max(254)

export const passwordSchema = z
  .string()
  .min(10, 'weak_password')
  .refine((v) => /[A-Za-z]/.test(v) && /\d/.test(v), 'weak_password')

const optionalText = (re: RegExp, msg: string) =>
  z
    .string()
    .trim()
    .transform((v) => normalizeDigits(v))
    .refine((v) => v === '' || re.test(v), msg)
    .optional()

export const businessRegistrationSchema = z
  .object({
    name_en: z.string().trim().min(2, 'required').max(120),
    name_ar: z.string().trim().max(120).optional(),
    business_type: z.enum([
      'retail',
      'electronics',
      'mobile',
      'supermarket',
      'grocery',
      'spare_parts',
      'wholesale',
      'distributor',
      'other',
    ]),
    owner_name: z.string().trim().min(2, 'required').max(120),
    mobile: mobileSchema,
    email: emailSchema,
    city: z.string().trim().max(80).optional(),
    line1: z.string().trim().max(200).optional(),
    cr_number: optionalText(/^[0-9A-Za-z-]{3,20}$/, 'invalid_cr'),
    vat_registered: z.boolean(),
    vat_number: optionalText(/^[0-9A-Za-z]{5,20}$/, 'invalid_vat'),
    /** The business address, <subdomain>.pocketacc.app. */
    subdomain: z.string().trim().toLowerCase().refine(validSubdomain, 'invalid_subdomain'),
  })
  .refine((v) => !v.vat_registered || (v.vat_number ?? '') !== '', { path: ['vat_number'], message: 'required' })

export type BusinessRegistrationForm = z.input<typeof businessRegistrationSchema>
