import { describe, expect, it } from 'vitest'
import ar from './ar'
import en from './en'
import { formatMoney } from './format'

function keys(obj: object, prefix = ''): string[] {
  return Object.entries(obj).flatMap(([k, v]) =>
    typeof v === 'object' && v !== null ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`],
  )
}

describe('translations', () => {
  it('Arabic has exactly the same keys as English', () => {
    expect(keys(ar).sort()).toEqual(keys(en).sort())
  })

  it('has no empty strings', () => {
    const lookup = (d: object, k: string) => k.split('.').reduce<unknown>((o, p) => (o as Record<string, unknown>)[p], d)
    const empty = [en, ar].flatMap((d) => keys(d).filter((k) => lookup(d, k) === ''))
    expect(empty).toEqual([])
  })
})

describe('language switching', () => {
  it('sets <html dir="rtl" lang="ar"> for Arabic and back to LTR for English', async () => {
    const { setLanguage } = await import('./index')
    setLanguage('ar')
    expect(document.documentElement.dir).toBe('rtl')
    expect(document.documentElement.lang).toBe('ar')
    setLanguage('en')
    expect(document.documentElement.dir).toBe('ltr')
  })
})

describe('formatMoney', () => {
  it('uses Western digits and 3 decimals in English', () => {
    expect(formatMoney('1234.5', 'OMR', 3, 'en')).toMatch(/1,234\.500/)
  })

  it('uses Arabic-Indic digits in Arabic', () => {
    const s = formatMoney('1234.5', 'OMR', 3, 'ar')
    expect(s).toMatch(/[٠-٩]/)
    expect(s).not.toMatch(/[0-9]/)
  })

  it('keeps precision for large string amounts', () => {
    expect(formatMoney('123456789012.345', 'OMR', 3, 'en')).toContain('123,456,789,012.345')
  })
})
