import { describe, expect, it } from 'vitest'
import { businessRegistrationSchema, normalizeMobile, normalizeVatNumber, passwordSchema, validVatNumber } from './validation'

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
