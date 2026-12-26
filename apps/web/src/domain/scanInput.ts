import { normalizeDigits } from './money'
/** "12*6291234567894" or "2.5 * rice" → quantity and the rest; otherwise no quantity. */
export function splitQuantity(input: string): { quantity: string | null; term: string } {
  const m = /^(\d+(?:\.\d{1,3})?)\s*[*×]\s*(.*)$/.exec(normalizeDigits(input.trim()))
  if (!m || Number(m[1]) <= 0) return { quantity: null, term: input.trim() }
  return { quantity: m[1].includes('.') ? m[1].replace(/\.?0+$/, '') : m[1], term: m[2].trim() }
}
