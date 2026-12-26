import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { rememberDiscountPct } from '../domain/cart'
import { normalizeDigits } from '../domain/money'

const clean = (v: string) => normalizeDigits(v).replace(/[^\d.]/g, '')

/**
 * A discount typed as a percent or an OMR amount. The button beside the box switches between
 * them; the choice becomes this device's default for new discounts.
 */
export function DiscountField({
  label,
  value,
  pct,
  onChange,
  onModeChange,
  inline = false,
  small = false,
  invalid = false,
}: {
  label: string
  value: string
  pct: boolean
  onChange: (value: string) => void
  onModeChange: (pct: boolean) => void
  /** Label to the start, box to the end, on one row. */
  inline?: boolean
  /** Compact caption above the box, as in the cart lines. */
  small?: boolean
  invalid?: boolean
}) {
  const { t } = useTranslation()
  const id = useId()
  const hint = `${label}: ${pct ? t('pos.discountUseAmount') : t('pos.discountUsePct')}`
  const toggle = () => {
    rememberDiscountPct(!pct)
    onModeChange(!pct)
  }
  const box = (
    <div className="flex" dir="ltr">
      <input
        id={id}
        className={`block min-h-11 w-full min-w-0 rounded-s-lg border border-slate-300 bg-white px-2 text-end text-base tabular-nums shadow-sm focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-100 sm:text-sm ${invalid ? 'border-red-500' : ''}`}
        inputMode="decimal"
        placeholder="0"
        value={value}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(clean(e.target.value))}
      />
      <button
        type="button"
        className="min-h-11 min-w-12 shrink-0 rounded-e-lg border border-s-0 border-slate-300 bg-slate-50 px-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-100"
        onClick={toggle}
        aria-label={hint}
        title={hint}
      >
        {pct ? '%' : t('pos.omr')}
      </button>
    </div>
  )
  if (inline)
    return (
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="text-slate-600">
          {label}
        </label>
        <div className="w-40">{box}</div>
      </div>
    )
  return (
    <div className={small ? 'w-36 text-xs text-slate-600' : ''}>
      <label htmlFor={id} className={small ? '' : 'mb-1 block text-sm font-medium text-slate-700'}>
        {label}
      </label>
      {box}
    </div>
  )
}
