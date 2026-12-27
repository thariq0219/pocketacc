import { useTranslation } from 'react-i18next'
import type { TaxConfig } from '../data/api/catalog'
import {
  invalidLines,
  removeLine,
  setDiscount,
  setLineDiscountPct,
  setLineVat,
  setPrice,
  setQuantity,
  type Cart,
} from '../domain/cart'
import type { PricedCart } from '../domain/pricing'
import { normalizeDigits } from '../domain/money'
import { DiscountField } from './DiscountField'
import { Code, EmptyState, MoneyText } from './ui'

const inputCls =
  'block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 text-end text-base tabular-nums shadow-sm focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-100 sm:text-sm aria-[invalid=true]:border-red-500'

const clean = (v: string) => normalizeDigits(v).replace(/[^\d.]/g, '')

/** Editable cart lines. Price and discount inputs appear only for users allowed to change them. */
export function CartLines({
  cart,
  onChange,
  priced,
  canDiscount,
  vat,
}: {
  cart: Cart
  onChange: (c: Cart) => void
  priced: PricedCart | null
  canDiscount: boolean
  /** Proformas of a VAT-registered business: the VAT rates, so one-off lines can choose theirs. */
  vat?: TaxConfig[]
}) {
  const { t } = useTranslation()
  const bad = new Set(invalidLines(cart))
  if (cart.lines.length === 0) return <EmptyState>{t('pos.cartEmpty')}</EmptyState>

  const step = (key: string, qty: string, delta: number) => {
    const n = Math.max(0, Math.round((Number(qty || 0) + delta) * 1000) / 1000)
    onChange(n === 0 ? removeLine(cart, key) : setQuantity(cart, key, String(n)))
  }

  return (
    <ul className="divide-y divide-slate-100 rounded-xl bg-white shadow-sm ring-1 ring-slate-200">
      {cart.lines.map((l, i) => (
        <li key={l.key} className="space-y-2 p-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="truncate font-medium">{l.label}</div>
              {l.custom ? (
                <span className="text-xs font-medium text-amber-700">{t('proformas.oneOff')}</span>
              ) : (
                <Code>{l.sku}</Code>
              )}
            </div>
            <div className="shrink-0 text-end font-semibold">
              <MoneyText value={priced?.lines[i]?.total ?? null} />
            </div>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                className="min-h-11 min-w-11 rounded-lg text-lg font-semibold ring-1 ring-slate-300 hover:bg-slate-50"
                onClick={() => step(l.key, l.quantity, -1)}
                aria-label={`− ${l.label}`}
              >
                −
              </button>
              <label className="w-20">
                <span className="sr-only">{t('common.quantity')}</span>
                <input
                  className={inputCls}
                  inputMode={l.allows_decimal ? 'decimal' : 'numeric'}
                  value={l.quantity}
                  aria-invalid={bad.has(l.key)}
                  onChange={(e) => onChange(setQuantity(cart, l.key, clean(e.target.value)))}
                />
              </label>
              <button
                type="button"
                className="min-h-11 min-w-11 rounded-lg text-lg font-semibold ring-1 ring-slate-300 hover:bg-slate-50"
                onClick={() => step(l.key, l.quantity, 1)}
                aria-label={`+ ${l.label}`}
              >
                +
              </button>
            </div>
            {canDiscount || l.open_price ? (
              <>
                <label className="w-28 text-xs text-slate-600">
                  {t('pos.price')}
                  <input
                    className={inputCls}
                    inputMode="decimal"
                    value={l.price}
                    onChange={(e) => onChange(setPrice(cart, l.key, clean(e.target.value)))}
                  />
                </label>
                {canDiscount && (
                  <DiscountField
                    small
                    label={t('pos.discount')}
                    value={l.discount}
                    pct={Boolean(l.discount_pct)}
                    invalid={bad.has(l.key)}
                    onChange={(v) => onChange(setDiscount(cart, l.key, v))}
                    onModeChange={(pct) => onChange(setLineDiscountPct(cart, l.key, pct))}
                  />
                )}
              </>
            ) : (
              <span className="pb-3 text-sm text-slate-600">
                × <MoneyText value={l.price} />
              </span>
            )}
            {l.custom && vat && vat.length > 0 && (
              <>
                <label className="w-40 text-xs text-slate-600">
                  {t('proformas.tax')}
                  <select
                    className="block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 text-base shadow-sm sm:text-sm"
                    value={l.tax_code}
                    onChange={(e) => onChange(setLineVat(cart, l.key, { tax_code: e.target.value }))}
                  >
                    {vat.map((x) => (
                      <option key={x.code} value={x.code}>
                        {x.name_en} ({Number(x.rate)}%)
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex min-h-11 items-center gap-2 text-xs text-slate-600">
                  <input
                    type="checkbox"
                    className="h-4 w-4"
                    checked={l.price_includes_vat}
                    onChange={(e) => onChange(setLineVat(cart, l.key, { price_includes_vat: e.target.checked }))}
                  />
                  {t('proformas.priceIncludesVat')}
                </label>
              </>
            )}
            <button
              type="button"
              className="ms-auto min-h-11 rounded-lg px-3 text-sm text-red-700 hover:bg-red-50"
              onClick={() => onChange(removeLine(cart, l.key))}
            >
              {t('common.remove')}
            </button>
          </div>
        </li>
      ))}
    </ul>
  )
}
