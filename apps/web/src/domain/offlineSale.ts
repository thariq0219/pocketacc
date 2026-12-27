import type { SaleDetail } from '../data/api/sales'
import type { Cart, PaymentPlan } from './cart'
import { amountValue, invoiceDiscountAmount } from './cart'
import type { OrderType } from './menu'
import { Money } from './money'
import type { PricedCart } from './pricing'

/**
 * The receipt of a sale made offline, built on the device from the cart and the same pricing
 * engine the server uses. It prints exactly what the customer paid; the server keeps these
 * prices when the sale syncs (docs/OFFLINE_SYNC.md §6). No QR code: the public link exists
 * only after sync.
 */
export function offlineSaleDetail(input: {
  id: string
  invoice_number: string
  business_id: string
  branch_id: string
  created_at: string
  business_date: string
  cart: Cart
  priced: PricedCart
  rates: Record<string, string>
  plan: PaymentPlan
  /** Names in both languages, from the device catalog (same order as cart lines). */
  names: ({ sku: string; name_en: string; name_ar: string | null } | null)[]
  /** Restaurant order details, printed on the receipt. */
  order?: { type: OrderType; number: string; ref: string | null }
}): SaleDetail {
  const { cart, priced, plan } = input
  const remaining = Money.of(plan.remaining)
  const paid = Money.of(plan.paid)
  let cashChange = Money.of(plan.change)
  return {
    header: {
      public_token: null,
      id: input.id,
      business_id: input.business_id,
      branch_id: input.branch_id,
      cashier_id: '',
      doc_type: 'invoice',
      invoice_number: input.invoice_number,
      original_sale_id: null,
      proforma_id: null,
      customer_id: cart.customer?.id ?? null,
      customer_snapshot: cart.customer
        ? { name: cart.customer.name, mobile: cart.customer.mobile, vat_number: cart.customer.vat_number }
        : null,
      status: 'finalized',
      invoice_discount: invoiceDiscountAmount(cart),
      subtotal: priced.subtotal,
      discount_total: priced.discount_total,
      taxable_total: priced.taxable_total,
      vat_total: priced.vat_total,
      rounding_adjustment: '0.000',
      grand_total: priced.grand_total,
      amount_paid: plan.paid,
      balance_due: plan.remaining,
      payment_status: remaining.isZero() ? 'paid' : paid.isZero() ? 'unpaid' : 'partial',
      notes: null,
      business_date: input.business_date,
      order_type: input.order?.type ?? null,
      order_number: input.order?.number ?? null,
      order_ref: input.order?.ref ?? null,
      void_reason: null,
      voided_at: null,
      created_at: input.created_at,
    },
    items: cart.lines.map((l, i) => {
      const p = priced.lines[i]
      const n = input.names[i]
      return {
        id: `${input.id}:${i + 1}`,
        line_no: i + 1,
        product_id: l.product_id,
        variant_id: l.variant_id,
        sku: n?.sku ?? l.sku,
        name_en: n?.name_en ?? l.label,
        name_ar: n?.name_ar ?? null,
        quantity: amountValue(l.quantity),
        unit_price: Money.of(amountValue(l.price)).toString(),
        catalog_price: l.selling_price,
        price_includes_vat: l.price_includes_vat,
        line_discount: p.line_discount,
        invoice_discount: p.invoice_discount,
        tax_code: l.tax_code,
        tax_rate: input.rates[l.tax_code] ?? '0',
        line_gross: p.gross,
        line_net: p.net,
        line_vat: p.vat,
        line_total: p.total,
      }
    }),
    payments: plan.payments.map((p, i) => {
      const change = p.method === 'cash' ? cashChange : Money.zero()
      if (p.method === 'cash') cashChange = Money.zero()
      return {
        id: `${input.id}:p${i + 1}`,
        method: p.method,
        amount: p.amount,
        tendered: p.tendered ?? null,
        change_given: change.toString(),
        reference: p.reference ?? null,
        received_at: input.created_at,
      }
    }),
    creditNote: null,
    original: null,
  }
}
