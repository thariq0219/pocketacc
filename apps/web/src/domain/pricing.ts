import Decimal from 'decimal.js'

/**
 * Sales tax engine (docs/TAX_INVOICING.md §3). Mirrors app.price_cart in
 * supabase/migrations/20261227000013_sales.sql; both run the cases in pricing.fixtures.json.
 *
 *  exclusive:  gross = round3(qty × price); net = gross − discount; vat = round3(net × rate / 100); total = net + vat
 *  inclusive:  gross = round3(qty × price); total = gross − discount; net = round3(total × 100 / (100 + rate)); vat = total − net
 *
 * An invoice-level discount is split across lines in proportion to each line's amount after its
 * own discount, in whole baisa, using the largest-remainder method (so the parts sum exactly).
 */
const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP })

export interface PriceLineInput {
  qty: string
  price: string
  discount: string // line discount amount (≥ 0)
  rate: string // VAT %
  inclusive: boolean
}

export interface PricedLine {
  gross: string
  line_discount: string
  invoice_discount: string
  discount: string
  net: string
  vat: string
  total: string
}

export interface PricedCart {
  lines: PricedLine[]
  subtotal: string
  discount_total: string
  taxable_total: string
  vat_total: string
  grand_total: string
}

export class PricingError extends Error {
  readonly key: string
  constructor(key: string) {
    super(key)
    this.key = key
  }
}

const r3 = (d: Decimal) => d.toDecimalPlaces(3, D.ROUND_HALF_UP)
const s3 = (d: Decimal) => d.toFixed(3)

/** Split `amount` (3 dp) across `bases` proportionally, in whole baisa, largest remainder first. */
export function allocate(amount: string, bases: string[]): string[] {
  const total = bases.reduce((s, b) => s.plus(b), new D(0))
  const baisa = new D(amount).times(1000)
  if (baisa.isZero()) return bases.map(() => '0.000')
  if (total.lte(0)) throw new PricingError('discount_exceeds_total')
  const raw = bases.map((b) => baisa.times(b).dividedBy(total))
  const floors = raw.map((r) => r.floor())
  let remainder = baisa.minus(floors.reduce((s, f) => s.plus(f), new D(0))).toNumber()
  const order = raw.map((r, i) => ({ i, frac: r.minus(floors[i]) })).sort((a, b) => b.frac.comparedTo(a.frac) || a.i - b.i)
  for (const { i } of order) {
    if (remainder <= 0) break
    floors[i] = floors[i].plus(1)
    remainder -= 1
  }
  return floors.map((f) => s3(f.dividedBy(1000)))
}

export function priceCart(lines: PriceLineInput[], invoiceDiscount = '0'): PricedCart {
  const pre = lines.map((l) => {
    const qty = new D(l.qty)
    const price = new D(l.price)
    const disc = r3(new D(l.discount || '0'))
    if (qty.lte(0)) throw new PricingError('invalid_quantity')
    if (price.lt(0) || disc.lt(0)) throw new PricingError('invalid_price')
    const gross = r3(qty.times(price))
    if (disc.gt(gross)) throw new PricingError('discount_exceeds_total')
    return { l, gross, disc, base: gross.minus(disc) }
  })
  const invDisc = r3(new D(invoiceDiscount || '0'))
  if (invDisc.lt(0)) throw new PricingError('invalid_price')
  const baseTotal = pre.reduce((s, p) => s.plus(p.base), new D(0))
  if (invDisc.gt(baseTotal)) throw new PricingError('discount_exceeds_total')
  const alloc = allocate(
    s3(invDisc),
    pre.map((p) => s3(p.base)),
  )

  let subtotal = new D(0)
  let discountTotal = new D(0)
  let taxable = new D(0)
  let vatTotal = new D(0)
  let grand = new D(0)
  const out = pre.map((p, i) => {
    const a = new D(alloc[i])
    const after = p.base.minus(a)
    const rate = new D(p.l.rate)
    let net: Decimal, vat: Decimal, total: Decimal
    if (p.l.inclusive) {
      total = after
      net = r3(after.times(100).dividedBy(rate.plus(100)))
      vat = total.minus(net)
    } else {
      net = after
      vat = r3(net.times(rate).dividedBy(100))
      total = net.plus(vat)
    }
    subtotal = subtotal.plus(p.gross)
    discountTotal = discountTotal.plus(p.disc).plus(a)
    taxable = taxable.plus(net)
    vatTotal = vatTotal.plus(vat)
    grand = grand.plus(total)
    return {
      gross: s3(p.gross),
      line_discount: s3(p.disc),
      invoice_discount: s3(a),
      discount: s3(p.disc.plus(a)),
      net: s3(net),
      vat: s3(vat),
      total: s3(total),
    }
  })
  return {
    lines: out,
    subtotal: s3(subtotal),
    discount_total: s3(discountTotal),
    taxable_total: s3(taxable),
    vat_total: s3(vatTotal),
    grand_total: s3(grand),
  }
}

/** Change for a cash payment, and how much of the tendered cash counts towards the sale. */
export function cashApplied(tendered: string, due: string): { amount: string; change: string } {
  const t = new D(tendered)
  const d = new D(due)
  if (d.lte(0)) return { amount: '0.000', change: s3(t) }
  return t.gte(d) ? { amount: s3(d), change: s3(t.minus(d)) } : { amount: s3(t), change: '0.000' }
}
