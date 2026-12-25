import { Money, normalizeDigits } from './money'

/**
 * Line arithmetic shared by purchases and purchase orders. Mirrors app.line_amounts in SQL
 * (supabase/migrations/20261226000010_purchasing.sql) so the preview equals what is posted:
 * net = round(qty × unit cost, 3); VAT = round(net × rate / 100, 3), half-up.
 */
export function lineAmounts(qty: string, unitCost: string, rate: string) {
  const net = Money.of(unitCost).times(qty).round()
  const vat = net.times(rate).dividedBy(100).round()
  return { net, vat, total: net.plus(vat) }
}

export function sumLines(lines: { quantity: string; unit_cost: string; rate: string }[]) {
  let subtotal = Money.zero()
  let vat = Money.zero()
  for (const l of lines) {
    if (parseDecimal(l.quantity, 3) === null || parseDecimal(l.unit_cost, 4) === null) continue
    const a = lineAmounts(l.quantity, l.unit_cost, l.rate)
    subtotal = subtotal.plus(a.net)
    vat = vat.plus(a.vat)
  }
  return { subtotal, vat, total: subtotal.plus(vat) }
}

/**
 * Validate user input for a decimal quantity or price (accepts Arabic-Indic digits).
 * Returns the ASCII string, or null if it is not a number with at most `maxDecimals` places.
 */
export function parseDecimal(input: string, maxDecimals: number, { allowNegative = false } = {}): string | null {
  const s = normalizeDigits(input).trim()
  const re = allowNegative ? /^-?\d{1,11}(\.\d+)?$/ : /^\d{1,11}(\.\d+)?$/
  if (!re.test(s)) return null
  const decimals = s.split('.')[1]?.length ?? 0
  return decimals <= maxDecimals ? s : null
}

/** EAN-13 check digit for a 12-digit body (mirrors app.ean13_check_digit). */
export function ean13CheckDigit(body: string): number {
  let sum = 0
  for (let i = 0; i < 12; i++) sum += Number(body[i]) * (i % 2 ? 3 : 1)
  return (10 - (sum % 10)) % 10
}

export function isValidEan13(code: string): boolean {
  return /^\d{13}$/.test(code) && ean13CheckDigit(code.slice(0, 12)) === Number(code[12])
}
