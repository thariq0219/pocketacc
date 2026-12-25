import { useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocalName } from '../app/business'
import { catalogService, type ProductDetail, type ProductListItem } from '../data/api/catalog'
import { toAppError } from '../data/api/errors'
import { useDebounced } from './hooks'
import { Code } from './ui'

export interface PickedItem {
  product_id: string
  variant_id: string | null
  sku: string
  label: string
  purchase_price: string | null
  tax_code: string
  selling_price: string
  price_includes_vat: boolean
  unit_id: string
  open_price: boolean
}

/**
 * Search box for adding products to a document. Typing searches name/SKU; pressing Enter
 * with a scanned barcode or SKU picks the exact match. Variant products ask for the variant.
 */
export function ProductPicker({
  businessId,
  onPick,
  stockOnly = false,
  autoFocus,
}: {
  businessId: string
  onPick: (item: PickedItem) => void
  stockOnly?: boolean
  autoFocus?: boolean
}) {
  const { t } = useTranslation()
  const name = useLocalName()
  const id = useId()
  const [text, setText] = useState('')
  const [variantsOf, setVariantsOf] = useState<ProductDetail | null>(null)
  const [error, setError] = useState('')
  const q = useDebounced(text.trim())

  const results = useQuery({
    queryKey: ['picker', businessId, q],
    queryFn: () => catalogService.search(businessId, { query: q, limit: 10 }),
    enabled: q.length >= 2,
  })
  const items = (results.data?.items ?? []).filter((p) => !stockOnly || p.track_stock)

  const reset = () => {
    setText('')
    setVariantsOf(null)
    setError('')
  }

  const choose = async (p: ProductListItem, variantId: string | null = null) => {
    setError('')
    if (p.has_variants && !variantId) {
      try {
        setVariantsOf(await catalogService.get(p.id))
      } catch (e) {
        setError(t(`errors.${toAppError(e).key}`))
      }
      return
    }
    onPick({
      product_id: p.id,
      variant_id: null,
      sku: p.sku,
      label: name(p.name_en, p.name_ar),
      purchase_price: p.purchase_price,
      tax_code: p.tax_code,
      selling_price: p.selling_price,
      price_includes_vat: p.price_includes_vat,
      unit_id: p.unit_id,
      open_price: p.open_price ?? false,
    })
    reset()
  }

  const chooseVariant = (d: ProductDetail, v: ProductDetail['variants'][number]) => {
    onPick({
      product_id: d.id,
      variant_id: v.id,
      sku: v.sku,
      label: `${name(d.name_en, d.name_ar)} – ${name(v.name_en, v.name_ar)}`,
      purchase_price: v.purchase_price ?? d.purchase_price ?? null,
      tax_code: d.tax_code,
      selling_price: v.selling_price ?? d.selling_price,
      price_includes_vat: d.price_includes_vat,
      unit_id: d.unit_id,
      open_price: d.open_price ?? false,
    })
    reset()
  }

  // Enter = scanner: exact barcode/SKU first, otherwise the single search result.
  const onEnter = async () => {
    const code = text.trim()
    if (!code) return
    try {
      const hit = await catalogService.lookup(businessId, code)
      if (hit) {
        const d = await catalogService.get(hit.product_id)
        if (hit.variant_id) {
          const v = d.variants.find((x) => x.id === hit.variant_id)
          if (v) return chooseVariant(d, v)
        }
        if (d.has_variants) return setVariantsOf(d)
        onPick({
          product_id: d.id,
          variant_id: null,
          sku: d.sku,
          label: name(d.name_en, d.name_ar),
          purchase_price: d.purchase_price ?? null,
          tax_code: d.tax_code,
          selling_price: d.selling_price,
          price_includes_vat: d.price_includes_vat,
          unit_id: d.unit_id,
          open_price: d.open_price ?? false,
        })
        return reset()
      }
      if (items.length === 1) return void choose(items[0])
      setError(t('products.notFound'))
    } catch (e) {
      setError(t(`errors.${toAppError(e).key}`))
    }
  }

  return (
    <div className="relative">
      <label htmlFor={id} className="sr-only">
        {t('products.searchPlaceholder')}
      </label>
      <input
        id={id}
        value={text}
        autoFocus={autoFocus}
        onChange={(e) => {
          setText(e.target.value)
          setVariantsOf(null)
          setError('')
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            void onEnter()
          }
          if (e.key === 'Escape') reset()
        }}
        placeholder={t('products.searchPlaceholder')}
        autoComplete="off"
        className="block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-base shadow-sm focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-100 sm:text-sm"
        role="combobox"
        aria-expanded={items.length > 0 || Boolean(variantsOf)}
        aria-controls={`${id}-list`}
      />
      {error && (
        <p className="mt-1 text-xs text-red-600" role="alert">
          {error}
        </p>
      )}
      {(variantsOf || (q.length >= 2 && items.length > 0)) && (
        <ul
          id={`${id}-list`}
          role="listbox"
          className="absolute inset-x-0 z-20 mt-1 max-h-72 overflow-auto rounded-lg bg-white py-1 shadow-lg ring-1 ring-slate-200"
        >
          {variantsOf
            ? variantsOf.variants
                .filter((v) => v.is_active)
                .map((v) => (
                  <li key={v.id} role="option" aria-selected={false}>
                    <button
                      type="button"
                      className="flex min-h-11 w-full items-center justify-between gap-3 px-3 text-start text-sm hover:bg-slate-50"
                      onClick={() => chooseVariant(variantsOf, v)}
                    >
                      <span>{name(v.name_en, v.name_ar)}</span>
                      <Code>{v.sku}</Code>
                    </button>
                  </li>
                ))
            : items.map((p) => (
                <li key={p.id} role="option" aria-selected={false}>
                  <button
                    type="button"
                    className="flex min-h-11 w-full items-center justify-between gap-3 px-3 text-start text-sm hover:bg-slate-50"
                    onClick={() => void choose(p)}
                  >
                    <span>
                      {name(p.name_en, p.name_ar)}
                      {p.has_variants && <span className="ms-2 text-xs text-slate-500">({t('products.variants')})</span>}
                    </span>
                    <Code>{p.sku}</Code>
                  </button>
                </li>
              ))}
        </ul>
      )}
    </div>
  )
}
