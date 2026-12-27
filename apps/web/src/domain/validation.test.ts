import { describe, expect, it } from 'vitest'
import {
  businessRegistrationSchema,
  emailSchema,
  mobileSchema,
  normalizeMobile,
  normalizeVatNumber,
  passwordSchema,
  validVatNumber,
} from './validation'

describe('normalizeMobile', () => {
  it.each([
    ['91234567', '+96891234567'],
    ['9123 4567', '+96891234567'],
    ['+968 9123-4567', '+96891234567'],
    ['0096891234567', '+96891234567'],
    ['٩١٢٣٤٥٦٧', '+96891234567'],
  ])('%s → %s', (input, out) => {
    expect(normalizeMobile(input)).toBe(out)
  })
})

describe('passwordSchema', () => {
  it('requires 10+ characters with letters and digits', () => {
    expect(passwordSchema.safeParse('short1').success).toBe(false)
    expect(passwordSchema.safeParse('onlyletterslong').success).toBe(false)
    expect(passwordSchema.safeParse('goodpass123').success).toBe(true)
  })
})

describe('businessRegistrationSchema', () => {
  const base = {
    name_en: 'Muscat Mobiles',
    business_type: 'mobile' as const,
    owner_name: 'Ahmed',
    mobile: '91234567',
    email: 'shop@example.com',
    vat_registered: false,
    subdomain: ' Muscat-Mobiles ',
  }

  it('accepts a minimal valid form and normalizes the mobile', () => {
    const r = businessRegistrationSchema.safeParse(base)
    expect(r.success).toBe(true)
    if (r.success) expect(r.data.mobile).toBe('+96891234567')
    if (r.success) expect(r.data.subdomain).toBe('muscat-mobiles')
  })

  it('requires a VAT number when VAT registered', () => {
    const r = businessRegistrationSchema.safeParse({ ...base, vat_registered: true })
    expect(r.success).toBe(false)
  })

  it('rejects malformed CR numbers', () => {
    expect(businessRegistrationSchema.safeParse({ ...base, cr_number: 'a b' }).success).toBe(false)
  })

  it('requires a valid business address', () => {
    expect(businessRegistrationSchema.safeParse({ ...base, subdomain: '' }).success).toBe(false)
    expect(businessRegistrationSchema.safeParse({ ...base, subdomain: '-shop' }).success).toBe(false)
  })
})

describe('VAT numbers', () => {
  it('normalizes spaces, case and Arabic digits', () => {
    expect(normalizeVatNumber(' om 1100 123456 ')).toBe('OM1100123456')
    expect(normalizeVatNumber('om١١٠٠١٢٣٤٥٦')).toBe('OM1100123456')
  })
  it('Omani numbers are OM and 10 digits; other GCC numbers 5–20 letters and digits', () => {
    expect(validVatNumber('OM1100123456')).toBe(true)
    expect(validVatNumber('OM12345')).toBe(false)
    expect(validVatNumber('OM11001234567')).toBe(false)
    expect(validVatNumber('100123456700003')).toBe(true)
    expect(validVatNumber('1234')).toBe(false)
    expect(validVatNumber('AB-123')).toBe(false)
  })
})

describe('email and mobile', () => {
  it('checks emails like before', () => {
    expect(emailSchema.safeParse(' shop@example.com ')).toEqual({ success: true, data: 'shop@example.com' })
    expect(emailSchema.safeParse('')).toMatchObject({ success: false, error: { issues: [{ message: 'required' }] } })
    for (const bad of ['shop', 'a@b', 'a..b@example.com', '.a@example.com', 'a@example.c', `${'a'.repeat(250)}@example.com`])
      expect(emailSchema.safeParse(bad).success).toBe(false)
    expect(emailSchema.safeParse(undefined).success).toBe(false)
  })
  it('checks mobiles', () => {
    expect(mobileSchema.safeParse('91234567')).toEqual({ success: true, data: '+96891234567' })
    expect(mobileSchema.safeParse(' ')).toMatchObject({ success: false, error: { issues: [{ message: 'required' }] } })
    expect(mobileSchema.safeParse('12')).toMatchObject({ success: false, error: { issues: [{ message: 'invalid_mobile' }] } })
  })
})

describe('businessRegistrationSchema reports every field', () => {
  it('names each wrong field once', () => {
    const r = businessRegistrationSchema.safeParse({
      name_en: 'A',
      business_type: 'shop',
      owner_name: '',
      mobile: '',
      email: 'bad',
      vat_registered: true,
      vat_number: 'x',
      cr_number: 'a b',
      subdomain: '',
      city: 'c'.repeat(81),
    })
    expect(r.success).toBe(false)
    if (!r.success)
      expect(Object.fromEntries(r.error.issues.map((i) => [i.path[0], i.message]))).toEqual({
        name_en: 'required',
        business_type: 'required',
        owner_name: 'required',
        mobile: 'required',
        email: 'invalid_email',
        city: 'required',
        cr_number: 'invalid_cr',
        vat_number: 'invalid_vat',
        subdomain: 'invalid_subdomain',
      })
  })
  it('turns Arabic digits into Western ones in CR and VAT numbers', () => {
    const r = businessRegistrationSchema.safeParse({
      name_en: 'Shop',
      business_type: 'retail',
      owner_name: 'Ali',
      mobile: '91234567',
      email: 'a@example.com',
      vat_registered: true,
      vat_number: '١٢٣٤٥٦',
      cr_number: '١٢٣',
      subdomain: 'shop',
    })
    expect(r).toMatchObject({ success: true, data: { vat_number: '123456', cr_number: '123' } })
    expect(businessRegistrationSchema.safeParse(null).success).toBe(false)
  })
})
