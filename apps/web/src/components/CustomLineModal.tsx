import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { TaxConfig } from '../data/api/catalog'
import { normalizeDigits } from '../domain/money'
import { Alert, Button, Checkbox, Modal, SelectField, TextField } from './ui'

const QTY = /^\d+(\.\d{1,3})?$/
const PRICE = /^\d+(\.\d{1,3})?$/
const clean = (v: string) => normalizeDigits(v).replace(/[^\d.]/g, '')

export interface CustomLineInput {
  name: string
  quantity: string
  price: string
  tax_code: string
  price_includes_vat: boolean
}

/** A one-off proforma line: a service or an item not in the catalog (no stock effect). */
export function CustomLineModal({
  open,
  taxes,
  vatRegistered,
  onClose,
  onAdd,
}: {
  open: boolean
  taxes: TaxConfig[]
  vatRegistered: boolean
  onClose: () => void
  onAdd: (line: CustomLineInput) => void
}) {
  const { t } = useTranslation()
  const defaultTax = taxes.find((x) => x.is_default)?.code ?? taxes[0]?.code ?? 'STD'
  const [name, setName] = useState('')
  const [quantity, setQuantity] = useState('1')
  const [price, setPrice] = useState('')
  const [taxCode, setTaxCode] = useState('')
  const [inclusive, setInclusive] = useState(true)
  const [error, setError] = useState('')

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return setError(t('errors.custom_line_name_required'))
    if (!QTY.test(quantity) || Number(quantity) <= 0) return setError(t('errors.invalid_quantity'))
    if (!PRICE.test(price)) return setError(t('errors.invalid_price'))
    onAdd({ name: name.trim(), quantity, price, tax_code: taxCode || defaultTax, price_includes_vat: inclusive })
    setName('')
    setQuantity('1')
    setPrice('')
    setError('')
  }

  return (
    <Modal open={open} title={t('proformas.addOneOff')} onClose={onClose}>
      <form className="space-y-3" onSubmit={submit} noValidate>
        <p className="text-sm text-slate-600">{t('proformas.oneOffHelp')}</p>
        <TextField
          label={t('proformas.description')}
          value={name}
          maxLength={200}
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
        <div className="grid grid-cols-2 gap-3">
          <TextField
            label={t('proformas.quantity')}
            inputMode="decimal"
            ltr
            value={quantity}
            onChange={(e) => setQuantity(clean(e.target.value))}
          />
          <TextField
            label={t('proformas.unitPrice')}
            inputMode="decimal"
            ltr
            value={price}
            onChange={(e) => setPrice(clean(e.target.value))}
          />
        </div>
        {vatRegistered && (
          <>
            <SelectField label={t('proformas.tax')} value={taxCode || defaultTax} onChange={(e) => setTaxCode(e.target.value)}>
              {taxes.map((x) => (
                <option key={x.code} value={x.code}>
                  {x.name_en} ({Number(x.rate)}%)
                </option>
              ))}
            </SelectField>
            <Checkbox
              label={t('proformas.priceIncludesVat')}
              checked={inclusive}
              onChange={(e) => setInclusive(e.target.checked)}
            />
          </>
        )}
        {!vatRegistered && <p className="text-xs text-slate-500">{t('proformas.noVatHelp')}</p>}
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit">{t('proformas.add')}</Button>
        </div>
      </form>
    </Modal>
  )
}
