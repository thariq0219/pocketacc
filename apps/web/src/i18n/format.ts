import type { Language } from './index'

/**
 * Display formatting (docs/SYSTEM_ARCHITECTURE.md §6, decision Q14):
 * Arabic UI → Arabic-Indic digits via the ar-OM locale; English UI → Western digits.
 * Codes (SKU, barcode, invoice no., phone, VAT/CR) must NOT go through these helpers.
 */
const localeFor = (lang: Language) => (lang === 'ar' ? 'ar-OM' : 'en-OM')

/** `amount` is a decimal string ("1.250"); Intl formats strings without float conversion. */
export function formatMoney(amount: string, currency: string, decimals: number, lang: Language): string {
  return new Intl.NumberFormat(localeFor(lang), {
    style: 'currency',
    currency,
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(amount as unknown as number)
}

export function formatNumber(value: string | number, lang: Language, decimals = 0): string {
  return new Intl.NumberFormat(localeFor(lang), {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value as number)
}

export function formatDate(iso: string, lang: Language, timeZone = 'Asia/Muscat'): string {
  return new Intl.DateTimeFormat(localeFor(lang), { dateStyle: 'medium', timeZone }).format(new Date(iso))
}

/** Quantities: up to 3 decimals, trailing zeros dropped ("10.000" → "10"). */
export function formatQty(value: string | number, lang: Language): string {
  return new Intl.NumberFormat(localeFor(lang), { minimumFractionDigits: 0, maximumFractionDigits: 3 }).format(value as number)
}
