import Decimal from 'decimal.js'

/**
 * Decimal-safe money (docs/TAX_INVOICING.md §1). Never use JS numbers for amounts.
 * Amounts travel as strings ("1.250") and are rounded half-up to the currency's decimals.
 */
const D = Decimal.clone({ precision: 30, rounding: Decimal.ROUND_HALF_UP })

export type MoneyInput = string | number | Money

export class Money {
  private readonly value: Decimal
  readonly decimals: number

  private constructor(value: Decimal, decimals: number) {
    this.value = value
    this.decimals = decimals
  }

  static of(input: MoneyInput, decimals = 3): Money {
    if (input instanceof Money) return input
    if (typeof input === 'number' && !Number.isFinite(input)) throw new RangeError('Invalid amount')
    const s = typeof input === 'string' ? normalizeDigits(input).trim() : String(input)
    if (!/^-?\d+(\.\d+)?$/.test(s)) throw new RangeError(`Invalid amount: ${input}`)
    return new Money(new D(s), decimals)
  }

  static zero(decimals = 3): Money {
    return new Money(new D(0), decimals)
  }

  plus(other: MoneyInput): Money {
    return new Money(this.value.plus(Money.of(other, this.decimals).value), this.decimals)
  }

  minus(other: MoneyInput): Money {
    return new Money(this.value.minus(Money.of(other, this.decimals).value), this.decimals)
  }

  /** Multiply by a quantity or rate; the result is NOT rounded (call round()). */
  times(factor: string | number): Money {
    return new Money(this.value.times(new D(normalizeDigits(String(factor)))), this.decimals)
  }

  dividedBy(divisor: string | number): Money {
    return new Money(this.value.dividedBy(new D(normalizeDigits(String(divisor)))), this.decimals)
  }

  round(): Money {
    return new Money(this.value.toDecimalPlaces(this.decimals, D.ROUND_HALF_UP), this.decimals)
  }

  isNegative(): boolean {
    return this.value.isNegative() && !this.value.isZero()
  }

  isZero(): boolean {
    return this.value.isZero()
  }

  equals(other: MoneyInput): boolean {
    return this.value.equals(Money.of(other, this.decimals).value)
  }

  compare(other: MoneyInput): number {
    return this.value.comparedTo(Money.of(other, this.decimals).value)
  }

  /** Canonical wire/storage format, always exactly `decimals` places: "1.250". */
  toString(): string {
    return this.value.toFixed(this.decimals, D.ROUND_HALF_UP)
  }

  toJSON(): string {
    return this.toString()
  }
}

const EASTERN_ARABIC = '٠١٢٣٤٥٦٧٨٩'
const PERSIAN = '۰۱۲۳۴۵۶۷۸۹'

/** Convert Arabic-Indic / Persian digits and the Arabic decimal separator to ASCII. */
export function normalizeDigits(input: string): string {
  let out = ''
  for (const ch of input) {
    const a = EASTERN_ARABIC.indexOf(ch)
    const p = PERSIAN.indexOf(ch)
    if (a >= 0) out += String(a)
    else if (p >= 0) out += String(p)
    else if (ch === '٫') out += '.'
    else if (ch === '٬') continue
    else out += ch
  }
  return out
}
