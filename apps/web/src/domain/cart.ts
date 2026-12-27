import { Money } from './money'
import { priceCart, PricingError, type PricedCart } from './pricing'
import type { ProformaItem, SaleLineInput } from '../data/api/sales'
import type { ChosenOption, OrderDetails } from './menu'

/**
 * POS cart state (pure functions, no React). The cart previews totals with the same engine
 * the server uses; the server re-prices on create_sale and rejects a mismatch.
 */
export interface CartItemSource {
  product_id: string
  variant_id: string | null
  sku: string
  label: string
  selling_price: string
  price_includes_vat: boolean
  tax_code: string
  allows_decimal: boolean
  /** The price is entered at the sale (services, recharge cards); no discount permission needed. */
  open_price?: boolean
  /** Restaurant: chosen menu options (selling_price already includes them) and a kitchen note. */
  modifiers?: ChosenOption[]
  note?: string
}

export interface CartLine extends CartItemSource {
  key: string
  quantity: string
  /** Effective unit price; differs from selling_price only when overridden. */
  price: string
  /** Line discount as typed: an OMR amount, or a percent when discount_pct is set. */
  discount: string
  discount_pct?: boolean
  /** Price approved on a proforma: always sent to the server. */
  fixed_price?: boolean
  /** One-off proforma line: a typed description and price, no product and no stock. */
  custom?: boolean
}

export interface CartCustomer {
  id: string
  name: string
  mobile: string | null
  vat_number: string | null
}

export interface Cart {
  lines: CartLine[]
  /** An OMR amount, or a percent of the cart after line discounts when invoice_discount_pct is set. */
  invoice_discount: string
  invoice_discount_pct?: boolean
  customer: CartCustomer | null
  proforma_id: string | null
  /** Restaurant: order type and car / customer details. */
  order?: OrderDetails
}

/** Map a product picked in the UI (or a proforma line) to a cart item. */
export function toCartItem(
  picked: {
    product_id: string
    variant_id: string | null
    sku: string
    label: string
    selling_price: string
    price_includes_vat: boolean
    tax_code: string
    open_price?: boolean
  },
  allowsDecimal: boolean,
): CartItemSource {
  return {
    product_id: picked.product_id,
    variant_id: picked.variant_id,
    sku: picked.sku,
    label: picked.label,
    selling_price: Money.of(picked.selling_price || '0').toString(),
    price_includes_vat: picked.price_includes_vat,
    tax_code: picked.tax_code,
    allows_decimal: allowsDecimal,
    ...(picked.open_price ? { open_price: true } : {}),
  }
}

export const emptyCart = (): Cart => ({
  lines: [],
  invoice_discount: '',
  invoice_discount_pct: defaultDiscountPct(),
  customer: null,
  proforma_id: null,
})

/** Whether new discounts are typed as a percent (the default) or an OMR amount; kept per device. */
const DISCOUNT_MODE_KEY = 'pocketacc.discountMode'
export function defaultDiscountPct(): boolean {
  try {
    return globalThis.localStorage?.getItem(DISCOUNT_MODE_KEY) !== 'amount'
  } catch {
    return true
  }
}
export function rememberDiscountPct(pct: boolean): void {
  try {
    globalThis.localStorage?.setItem(DISCOUNT_MODE_KEY, pct ? 'pct' : 'amount')
  } catch {
    // storage unavailable: the choice lasts for this cart only
  }
}

export const lineKey = (productId: string, variantId: string | null) => `${productId}:${variantId ?? ''}`

/** Input as typed: empty means 0 and a trailing dot ("1.") is still being typed. */
export const amountValue = (v: string) => (v || '0').replace(/\.$/, '')
const isQty = (q: string, allowDecimal: boolean) => {
  const v = amountValue(q)
  return /^\d+(\.\d{1,3})?$/.test(v) && Number(v) > 0 && (allowDecimal || /^\d+$/.test(v))
}
const isAmount = (v: string) => /^\d+(\.\d{1,3})?$/.test(amountValue(v))
const safeMoney = (v: string) => (isAmount(v) ? Money.of(amountValue(v)) : Money.zero())
const isPct = (v: string) => /^\d+(\.\d{1,2})?$/.test(amountValue(v))
const validDiscount = (v: string, pct: boolean | undefined) => (pct ? isPct(v) : isAmount(v))

const lineGross = (l: CartLine) =>
  isQty(l.quantity, true) && isAmount(l.price)
    ? Money.of(amountValue(l.quantity)).times(amountValue(l.price)).round()
    : Money.zero()

/** A percent of a base, in whole baisa. */
const percentOf = (base: Money, pct: string) => base.times(amountValue(pct)).dividedBy(100).round()

/** The line discount in OMR (a percent is taken of quantity × price). */
export function lineDiscountAmount(l: CartLine): string {
  if (!validDiscount(l.discount, l.discount_pct)) return '0.000'
  return (l.discount_pct ? percentOf(lineGross(l), l.discount) : Money.of(amountValue(l.discount))).toString()
}

/** The invoice discount in OMR (a percent is taken of the cart after line discounts). */
export function invoiceDiscountAmount(cart: Cart): string {
  if (!validDiscount(cart.invoice_discount, cart.invoice_discount_pct)) return '0.000'
  if (!cart.invoice_discount_pct) return Money.of(amountValue(cart.invoice_discount)).toString()
  const base = cart.lines.reduce((s, l) => s.plus(lineGross(l)).minus(lineDiscountAmount(l)), Money.zero())
  return percentOf(base, cart.invoice_discount).toString()
}

/** Switch a discount between percent and amount, keeping what it is worth where possible. */
function convertDiscount(value: string, toPct: boolean, base: Money, amount: string): string {
  if (!isAmount(value) || safeMoney(value).isZero() || base.isZero()) return ''
  const v = toPct ? Money.of(amount, 2).times(100).dividedBy(base.toString()).round() : Money.of(amount)
  return v.toString().replace(/\.?0+$/, '')
}

export function setLineDiscountPct(cart: Cart, key: string, pct: boolean): Cart {
  return {
    ...cart,
    lines: cart.lines.map((l) =>
      l.key === key && Boolean(l.discount_pct) !== pct
        ? { ...l, discount_pct: pct, discount: convertDiscount(l.discount, pct, lineGross(l), lineDiscountAmount(l)) }
        : l,
    ),
  }
}

export function setInvoiceDiscountPct(cart: Cart, pct: boolean): Cart {
  if (Boolean(cart.invoice_discount_pct) === pct) return cart
  const base = cart.lines.reduce((s, l) => s.plus(lineGross(l)).minus(lineDiscountAmount(l)), Money.zero())
  return {
    ...cart,
    invoice_discount_pct: pct,
    invoice_discount: convertDiscount(cart.invoice_discount, pct, base, invoiceDiscountAmount(cart)),
  }
}

/** Add an item; an open-price item carries the price entered for it (one line per price). */
export function addItem(cart: Cart, item: CartItemSource, quantity = '1', price?: string): Cart {
  const unit = item.open_price && price !== undefined ? Money.of(price).toString() : item.selling_price
  // The same item with other options or another note is another line (the kitchen sees each).
  const options =
    item.modifiers?.length || item.note ? `:${(item.modifiers ?? []).map((m) => m.id).join(',')}:${item.note ?? ''}` : ''
  const base = lineKey(item.product_id, item.variant_id) + options
  const key = item.open_price ? `${base}:${unit}` : base
  const existing = cart.lines.find((l) => l.key === key)
  if (existing) {
    return setQuantity(
      cart,
      key,
      Money.of(existing.quantity)
        .plus(quantity)
        .toString()
        .replace(/\.?0+$/, ''),
    )
  }
  return {
    ...cart,
    lines: [...cart.lines, { ...item, key, quantity, price: unit, discount: '', discount_pct: defaultDiscountPct() }],
  }
}

/** Add a one-off line (proformas only): description, price and VAT typed in, no product. */
export function addCustomLine(
  cart: Cart,
  line: { name: string; quantity: string; price: string; tax_code: string; price_includes_vat: boolean },
  key: string = `custom:${crypto.randomUUID()}`,
): Cart {
  const price = Money.of(line.price).toString()
  return {
    ...cart,
    lines: [
      ...cart.lines,
      {
        product_id: '',
        variant_id: null,
        sku: '',
        label: line.name.trim(),
        selling_price: price,
        price_includes_vat: line.price_includes_vat,
        tax_code: line.tax_code,
        allows_decimal: true,
        open_price: true,
        custom: true,
        key,
        quantity: line.quantity,
        price,
        discount: '',
        discount_pct: defaultDiscountPct(),
      },
    ],
  }
}

/** A saved proforma line back in the cart, at the price approved on the proforma. */
export function proformaLine(i: ProformaItem, label: string, keySuffix = ''): CartLine {
  const quantity = i.quantity.replace(/\.?0+$/, '')
  if (i.custom || !i.product_id) {
    return {
      ...addCustomLine(
        emptyCart(),
        { name: i.name_en, quantity, price: i.unit_price, tax_code: i.tax_code, price_includes_vat: i.price_includes_vat },
        `custom:${i.id}`,
      ).lines[0],
      discount: i.line_discount,
      discount_pct: false,
      fixed_price: true,
    }
  }
  return {
    ...toCartItem(
      {
        product_id: i.product_id,
        variant_id: i.variant_id,
        sku: i.sku ?? '',
        label,
        selling_price: i.unit_price,
        price_includes_vat: i.price_includes_vat,
        tax_code: i.tax_code,
      },
      true,
    ),
    key: `${lineKey(i.product_id, i.variant_id)}${keySuffix}`,
    quantity,
    price: i.unit_price,
    discount: i.line_discount,
    discount_pct: false,
    fixed_price: true,
  }
}

export function setQuantity(cart: Cart, key: string, quantity: string): Cart {
  return { ...cart, lines: cart.lines.map((l) => (l.key === key ? { ...l, quantity } : l)) }
}

export function setPrice(cart: Cart, key: string, price: string): Cart {
  return { ...cart, lines: cart.lines.map((l) => (l.key === key ? { ...l, price } : l)) }
}

/** VAT of a one-off proforma line (catalog items take their VAT from the product). */
export function setLineVat(cart: Cart, key: string, vat: { tax_code?: string; price_includes_vat?: boolean }): Cart {
  return { ...cart, lines: cart.lines.map((l) => (l.key === key && l.custom ? { ...l, ...vat } : l)) }
}

export function setDiscount(cart: Cart, key: string, discount: string): Cart {
  return { ...cart, lines: cart.lines.map((l) => (l.key === key ? { ...l, discount } : l)) }
}

export function removeLine(cart: Cart, key: string): Cart {
  return { ...cart, lines: cart.lines.filter((l) => l.key !== key) }
}

/** Lines whose quantity cannot be sold (bad format, zero, or a fraction of a piece). */
export function invalidLines(cart: Cart): string[] {
  return cart.lines
    .filter(
      (l) =>
        !isQty(l.quantity, l.allows_decimal) ||
        !isAmount(l.price) ||
        !validDiscount(l.discount, l.discount_pct) ||
        (l.open_price === true && safeMoney(l.price).isZero()),
    )
    .map((l) => l.key)
}

/** True when the cart needs the sale.discount permission. */
export function needsDiscountPermission(cart: Cart): boolean {
  return (
    !safeMoney(cart.invoice_discount).isZero() ||
    cart.lines.some(
      (l) =>
        (!safeMoney(l.discount).isZero() && !l.fixed_price) ||
        (!l.fixed_price && !l.open_price && !safeMoney(l.price).equals(l.selling_price)),
    )
  )
}

export type CartTotals = { ok: true; priced: PricedCart } | { ok: false; error: string }

export function cartTotals(cart: Cart, rates: Record<string, string>, vatRegistered: boolean): CartTotals {
  if (cart.lines.length === 0) {
    return {
      ok: true,
      priced: {
        lines: [],
        subtotal: '0.000',
        discount_total: '0.000',
        taxable_total: '0.000',
        vat_total: '0.000',
        grand_total: '0.000',
      },
    }
  }
  if (cart.lines.some((l) => !isQty(l.quantity, l.allows_decimal))) return { ok: false, error: 'invalid_quantity' }
  if (invalidLines(cart).length > 0 || !validDiscount(cart.invoice_discount, cart.invoice_discount_pct))
    return { ok: false, error: 'invalid_price' }
  try {
    const priced = priceCart(
      cart.lines.map((l) => ({
        qty: amountValue(l.quantity),
        price: amountValue(l.price),
        discount: lineDiscountAmount(l),
        rate: vatRegistered ? (rates[l.tax_code] ?? '0') : '0',
        inclusive: l.price_includes_vat,
      })),
      invoiceDiscountAmount(cart),
    )
    return { ok: true, priced }
  } catch (e) {
    if (e instanceof PricingError) return { ok: false, error: e.key }
    return { ok: false, error: 'invalid_price' }
  }
}

/** Wire format for create_sale / save_proforma: catalog prices are not sent unless fixed. */
export function toSaleLines(cart: Cart) {
  return cart.lines.map((l): SaleLineInput => {
    if (l.custom) {
      return {
        custom: true,
        name_en: l.label,
        quantity: amountValue(l.quantity),
        unit_price: safeMoney(l.price).toString(),
        ...(!Money.of(lineDiscountAmount(l)).isZero() ? { discount: lineDiscountAmount(l) } : {}),
        tax_code: l.tax_code,
        price_includes_vat: l.price_includes_vat,
      }
    }
    const overridden = l.fixed_price || l.open_price || !safeMoney(l.price).equals(l.selling_price)
    const discounted = !Money.of(lineDiscountAmount(l)).isZero()
    return {
      product_id: l.product_id,
      variant_id: l.variant_id,
      quantity: amountValue(l.quantity),
      ...(overridden ? { unit_price: safeMoney(l.price).toString() } : {}),
      ...(discounted ? { discount: lineDiscountAmount(l) } : {}),
      ...(l.modifiers?.length ? { modifiers: l.modifiers.map((m) => m.id) } : {}),
      ...(l.note ? { note: l.note } : {}),
    }
  })
}

// ---------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------
export interface TenderLine {
  method: 'cash' | 'card' | 'bank_transfer'
  amount: string
  reference?: string
}

export interface PaymentPlan {
  /** What is sent to the server: amounts never exceed what is due; cash carries tendered. */
  payments: { method: TenderLine['method']; amount: string; tendered?: string; reference?: string }[]
  paid: string
  remaining: string
  change: string
  /** Non-cash amounts above the remaining balance are an error (cards cannot give change). */
  error: 'overpayment' | null
}

/**
 * Apply tenders in order: card/bank amounts are taken as entered; cash covers what remains,
 * and anything above is change.
 */
export function paymentPlan(due: string, tenders: TenderLine[]): PaymentPlan {
  let remaining = Money.of(due)
  let change = Money.zero()
  let error: PaymentPlan['error'] = null
  const payments: PaymentPlan['payments'] = []
  const ordered = [...tenders.filter((t) => t.method !== 'cash'), ...tenders.filter((t) => t.method === 'cash')]
  for (const t of ordered) {
    const amount = Money.of(t.amount || '0')
    if (amount.isZero() || amount.isNegative()) continue
    if (t.method === 'cash') {
      const applied = amount.compare(remaining) > 0 ? remaining : amount
      change = change.plus(amount.minus(applied))
      if (!applied.isZero()) payments.push({ method: 'cash', amount: applied.toString(), tendered: amount.toString() })
      remaining = remaining.minus(applied)
    } else {
      if (amount.compare(remaining) > 0) error = 'overpayment'
      payments.push({ method: t.method, amount: amount.toString(), reference: t.reference?.trim() || undefined })
      remaining = remaining.minus(amount)
    }
  }
  const paid = Money.of(due).minus(remaining)
  return {
    payments,
    paid: paid.toString(),
    remaining: (remaining.isNegative() ? Money.zero() : remaining).toString(),
    change: change.toString(),
    error,
  }
}
