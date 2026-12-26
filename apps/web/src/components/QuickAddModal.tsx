import { useMutation } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useArabicDocs, useLocalName } from '../app/business'
import { catalogService } from '../data/api/catalog'
import { normalizeDigits } from '../domain/money'
import { useErrorText } from './hooks'
import type { PickedItem } from './ProductPicker'
import { Alert, Button, Modal, TextField } from './ui'

const PRICE = /^\d+(\.\d{1,3})?$/
/** A scanned code (digits only) goes into the barcode field; anything else is the name. */
const looksLikeBarcode = (s: string) => /^\d{6,14}$/.test(s)

/** Create an item that is not in the catalog yet, from the sales screen, and add it to the sale. */
export function QuickAddModal({
  businessId,
  text,
  price,
  onClose,
  onAdded,
}: {
  businessId: string
  /** What was typed or scanned; null = closed. */
  text: string | null
  /** Starting price (e.g. from a proforma line). */
  price?: string
  onClose: () => void
  onAdded: (item: PickedItem) => void
}) {
  return text === null ? null : (
    <QuickAddForm key={text} businessId={businessId} text={text} price={price} onClose={onClose} onAdded={onAdded} />
  )
}

function QuickAddForm({
  businessId,
  text,
  price: initialPrice,
  onClose,
  onAdded,
}: {
  businessId: string
  text: string
  price?: string
  onClose: () => void
  onAdded: (item: PickedItem) => void
}) {
  const { t } = useTranslation()
  const arabic = useArabicDocs()
  const name = useLocalName()
  const errorText = useErrorText()
  const scanned = looksLikeBarcode(text)
  const [nameEn, setNameEn] = useState(scanned ? '' : text)
  const [nameAr, setNameAr] = useState('')
  const [price, setPrice] = useState(initialPrice ?? '')
  const [barcode, setBarcode] = useState(scanned ? text : '')
  const [error, setError] = useState('')

  const save = useMutation({
    mutationFn: async () => {
      const r = await catalogService.quickAdd({
        business_id: businessId,
        name_en: nameEn.trim(),
        name_ar: nameAr.trim() || undefined,
        selling_price: price,
        barcode: barcode.trim() || undefined,
      })
      return catalogService.get(r.id)
    },
    onSuccess: (d) =>
      onAdded({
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
      }),
    onError: (e) => setError(errorText(e)),
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setError('')
    if (!nameEn.trim()) return setError(t('errors.name_required'))
    if (!PRICE.test(price)) return setError(t('errors.invalid_price'))
    save.mutate()
  }

  return (
    <Modal open title={t('quickAdd.title')} onClose={onClose}>
      <form className="space-y-3" onSubmit={submit} noValidate>
        <p className="text-sm text-slate-600">{t('quickAdd.help')}</p>
        <TextField label={t('quickAdd.name')} value={nameEn} onChange={(e) => setNameEn(e.target.value)} autoFocus={!nameEn} />
        {arabic && (
          <TextField label={t('quickAdd.nameAr')} optional dir="rtl" value={nameAr} onChange={(e) => setNameAr(e.target.value)} />
        )}
        <TextField
          label={t('quickAdd.price')}
          inputMode="decimal"
          ltr
          value={price}
          autoFocus={!!nameEn}
          onChange={(e) => setPrice(normalizeDigits(e.target.value).replace(/[^\d.]/g, ''))}
        />
        <TextField
          label={t('quickAdd.barcode')}
          optional
          ltr
          inputMode="numeric"
          value={barcode}
          onChange={(e) => setBarcode(normalizeDigits(e.target.value).trim())}
        />
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {t('quickAdd.save')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
