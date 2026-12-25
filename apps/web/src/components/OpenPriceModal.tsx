import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { normalizeDigits } from '../domain/money'
import { Button, Modal, TextField } from './ui'

const PRICE = /^\d{1,9}(\.\d{1,3})?$/

/**
 * Asks for the price of an open-price item (a repair service, a recharge card…) when it is
 * added to a sale or proforma.
 */
export function OpenPriceModal({
  label,
  onConfirm,
  onClose,
}: {
  label: string
  onConfirm: (price: string) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [value, setValue] = useState('')
  const [error, setError] = useState('')

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const v = normalizeDigits(value.trim())
    if (!PRICE.test(v) || Number(v) <= 0) {
      setError(t('pos.openPriceInvalid'))
      return
    }
    onConfirm(v)
  }

  return (
    <Modal open title={t('pos.openPriceTitle')} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <p className="text-sm text-slate-600">{label}</p>
        <TextField
          label={t('pos.price')}
          inputMode="decimal"
          autoFocus
          ltr
          value={value}
          error={error}
          onChange={(e) => {
            setValue(e.target.value)
            setError('')
          }}
        />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit">{t('pos.addToSale')}</Button>
        </div>
      </form>
    </Modal>
  )
}
