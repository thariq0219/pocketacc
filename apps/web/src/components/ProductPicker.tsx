import { useQuery } from '@tanstack/react-query'
import { useId, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocalName } from '../app/business'
import { catalogService, type ProductDetail, type ProductListItem } from '../data/api/catalog'
import { isNetworkError, toAppError } from '../data/api/errors'
import { lookupCached, searchCached } from '../lib/offline/catalog'
import type { CachedItem } from '../lib/offline/db'
import { useOnline } from '../lib/offline/hooks'
import { useDebounced } from './hooks'
import { Code } from './ui'
import { splitQuantity } from '../domain/scanInput'

/** Lets the sales screen focus the search box (F2) and add an item by its code (quick buttons). */
export interface PickerHandle {
  focus: () => void
  pickCode: (code: string) => void
}

type Hit = { kind: 'online'; p: ProductListItem } | { kind: 'cached'; item: CachedItem }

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
  /** Typed before the code as "12*" (then scan): how many to add. */
  quantity?: string
}

/**
 * Search box for adding products to a document. Typing searches name/SKU; pressing Enter
 * with a scanned barcode or SKU picks the exact match. Variant products ask for the variant.
 * Without a connection it searches the device's copy of the catalog (each variant is its own row).
 */
export function ProductPicker({
  businessId,
  onPick,
  stockOnly = false,
  autoFocus,
  onQuickAdd,
  handle,
}: {
  businessId: string
  onPick: (item: PickedItem) => void
  stockOnly?: boolean
  autoFocus?: boolean
  /** When nothing matches (online): offer to create the item from what was typed or scanned. */
  onQuickAdd?: (text: string) => void
  handle?: Ref<PickerHandle>
}) {
  const { t } = useTranslation()
  const name = useLocalName()
  const id = useId()
  const [text, setText] = useState('')
  const [variantsOf, setVariantsOf] = useState<ProductDetail | null>(null)
  const [error, setError] = useState('')
  const [cachedChoices, setCachedChoices] = useState<CachedItem[] | null>(null)
  const { quantity, term } = splitQuantity(text)
  const q = useDebounced(term)
  const input = useRef<HTMLInputElement>(null)
  const online = useOnline()

  const results = useQuery({
    queryKey: ['picker', businessId, q, online],
    queryFn: async (): Promise<Hit[]> => {
      const cached = async () => (await searchCached(businessId, q, 10)).map((item): Hit => ({ kind: 'cached', item }))
      if (!navigator.onLine) return cached()
      try {
        const r = await catalogService.search(businessId, { query: q, limit: 10 })
        return r.items.map((p): Hit => ({ kind: 'online', p }))
      } catch (e) {
        if (isNetworkError(e)) return cached()
        throw e
      }
    },
    enabled: q.length >= 2,
    networkMode: 'always',
  })
  const hits = (results.data ?? []).filter((h) => !stockOnly || (h.kind === 'online' ? h.p.track_stock : h.item.track_stock))

  // Adds the quantity typed before the code ("12*"), if any.
  const emit = (item: PickedItem) => onPick(quantity ? { ...item, quantity } : item)

  const reset = () => {
    setText('')
    setVariantsOf(null)
    setCachedChoices(null)
    setError('')
  }

  const chooseCached = (i: CachedItem) => {
    emit({
      product_id: i.product_id,
      variant_id: i.variant_id,
      sku: i.sku,
      label: i.product_en ? `${name(i.product_en, i.product_ar)} – ${name(i.name_en, i.name_ar)}` : name(i.name_en, i.name_ar),
      purchase_price: null,
      tax_code: i.tax_code,
      selling_price: i.selling_price,
      price_includes_vat: i.price_includes_vat,
      unit_id: i.unit_id,
      open_price: i.open_price,
    })
    reset()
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
    emit({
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
    emit({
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

  const pick = (h: Hit) => (h.kind === 'online' ? void choose(h.p) : chooseCached(h.item))

  // Scanned (Enter) and not found: with quick add, open the new-item form at once with the code.
  const notFound = (code: string, viaButton = false) => {
    if (onQuickAdd && navigator.onLine && !viaButton) {
      reset()
      return onQuickAdd(code)
    }
    setError(t('products.notFound'))
  }

  // Enter = scanner: exact barcode/SKU first, otherwise the single search result.
  // viaButton: a quick button on the sales screen (its SKU), not what was typed.
  const onEnter = async (code = term, viaButton = false) => {
    if (!code) return
    const offlineLookup = async () => {
      const found = (await lookupCached(businessId, code)).filter((i) => !stockOnly || i.track_stock)
      if (found.length === 1) return chooseCached(found[0])
      if (found.length > 1) return setCachedChoices(found)
      if (!viaButton && hits.length === 1) return pick(hits[0])
      notFound(code, viaButton)
    }
    if (!navigator.onLine) return offlineLookup()
    try {
      const hit = await catalogService.lookup(businessId, code)
      if (hit) {
        const d = await catalogService.get(hit.product_id)
        if (hit.variant_id) {
          const v = d.variants.find((x) => x.id === hit.variant_id)
          if (v) return chooseVariant(d, v)
        }
        if (d.has_variants) return setVariantsOf(d)
        emit({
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
      if (!viaButton && hits.length === 1) return pick(hits[0])
      notFound(code, viaButton)
    } catch (e) {
      if (isNetworkError(e)) return offlineLookup()
      setError(t(`errors.${toAppError(e).key}`))
    }
  }

  useImperativeHandle(handle, () => ({
    focus: () => input.current?.focus(),
    pickCode: (code: string) => void onEnter(code, true),
  }))

  return (
    <div className="relative">
      <label htmlFor={id} className="sr-only">
        {t('products.searchPlaceholder')}
      </label>
      <input
        id={id}
        ref={input}
        value={text}
        autoFocus={autoFocus}
        onChange={(e) => {
          setText(e.target.value)
          setVariantsOf(null)
          setCachedChoices(null)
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
        aria-expanded={hits.length > 0 || Boolean(variantsOf) || Boolean(cachedChoices)}
        aria-controls={`${id}-list`}
      />
      {error && (
        <p className="mt-1 text-xs text-red-600" role="alert">
          {error}
        </p>
      )}
      {onQuickAdd &&
        online &&
        text.trim() !== '' &&
        !variantsOf &&
        (error === t('products.notFound') || (q === text.trim() && q.length >= 2 && results.isSuccess && hits.length === 0)) && (
          <button
            type="button"
            className="mt-1 min-h-11 text-sm font-semibold text-brand-700 hover:underline"
            onClick={() => {
              const typed = text.trim()
              reset()
              onQuickAdd(typed)
            }}
          >
            {t('quickAdd.offer', { text: text.trim() })}
          </button>
        )}
      {(variantsOf || cachedChoices || (q.length >= 2 && hits.length > 0)) && (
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
            : (cachedChoices ? cachedChoices.map((item): Hit => ({ kind: 'cached', item })) : hits).map((h) =>
                h.kind === 'online' ? (
                  <li key={h.p.id} role="option" aria-selected={false}>
                    <button
                      type="button"
                      className="flex min-h-11 w-full items-center justify-between gap-3 px-3 text-start text-sm hover:bg-slate-50"
                      onClick={() => void choose(h.p)}
                    >
                      <span>
                        {name(h.p.name_en, h.p.name_ar)}
                        {h.p.has_variants && <span className="ms-2 text-xs text-slate-500">({t('products.variants')})</span>}
                      </span>
                      <Code>{h.p.sku}</Code>
                    </button>
                  </li>
                ) : (
                  <li key={h.item.key} role="option" aria-selected={false}>
                    <button
                      type="button"
                      className="flex min-h-11 w-full items-center justify-between gap-3 px-3 text-start text-sm hover:bg-slate-50"
                      onClick={() => chooseCached(h.item)}
                    >
                      <span>
                        {h.item.product_en
                          ? `${name(h.item.product_en, h.item.product_ar)} – ${name(h.item.name_en, h.item.name_ar)}`
                          : name(h.item.name_en, h.item.name_ar)}
                      </span>
                      <Code>{h.item.sku}</Code>
                    </button>
                  </li>
                ),
              )}
        </ul>
      )}
    </div>
  )
}
