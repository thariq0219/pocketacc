import { describe, expect, it } from 'vitest'
import { formatDocumentNumber, templateError } from './numbering'

describe('templateError (mirrors the database rule)', () => {
  it.each([
    ['INV-{YYYY}-{SEQ:6}', 'business', 'yearly', null],
    ['{BRANCH}/{YY}{MM}/{SEQ:4}', 'branch', 'monthly', null],
    ['S{SEQ:7}', 'business', 'never', null],
    ['INV-{YYYY}', 'business', 'yearly', 'template_needs_one_seq'],
    ['INV-{SEQ}-{SEQ}', 'business', 'never', 'template_needs_one_seq'],
    ['INV-{SEQ:6}', 'business', 'yearly', 'template_needs_year'],
    ['INV-{YYYY}-{SEQ:6}', 'business', 'monthly', 'template_needs_month'],
    ['INV-{YYYY}-{SEQ:6}', 'branch', 'yearly', 'template_needs_branch'],
    ['INV <script>{SEQ}', 'business', 'never', 'template_invalid_chars'],
    ['', 'business', 'never', 'template_length'],
  ] as const)('%s (%s/%s) → %s', (template, scope, reset, expected) => {
    expect(templateError(template, scope, reset)).toBe(expected)
  })
})

describe('formatDocumentNumber', () => {
  // 2026-12-31 22:30 UTC is already 2027-01-01 in Muscat (UTC+4): numbering must use business time.
  const date = new Date('2026-12-31T22:30:00Z')

  it('renders tokens in the business timezone', () => {
    expect(formatDocumentNumber('INV-{YYYY}-{SEQ:6}', { seq: 123, date, timeZone: 'Asia/Muscat' })).toBe('INV-2027-000123')
    expect(formatDocumentNumber('{BRANCH}/{YY}{MM}/{SEQ:4}', { seq: 42, date, timeZone: 'Asia/Muscat', branchCode: 'B01' })).toBe(
      'B01/2701/0042',
    )
  })

  it('does not truncate numbers wider than the padding', () => {
    expect(formatDocumentNumber('S{SEQ:2}', { seq: 12345, date, timeZone: 'Asia/Muscat' })).toBe('S12345')
  })
})

describe('formatDocumentNumber — device and missing codes', () => {
  it('fills {DEVICE} and leaves absent branch/device codes empty', () => {
    const date = new Date('2026-06-15T12:00:00Z')
    expect(formatDocumentNumber('{DEVICE}-{SEQ}', { seq: 7, date, timeZone: 'Asia/Muscat', deviceCode: 'D03' })).toBe('D03-7')
    expect(formatDocumentNumber('{BRANCH}{DEVICE}{SEQ:3}', { seq: 7, date, timeZone: 'Asia/Muscat' })).toBe('007')
  })
})
