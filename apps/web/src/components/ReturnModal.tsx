import { useMutation, useQuery } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocalName } from '../app/business'
import { salesService, type PaymentMethod, type ReturnResult } from '../data/api/sales'
import { Money, normalizeDigits } from '../domain/money'
import { useErrorText } from './hooks'
import { Alert, Button, Checkbox, Modal, MoneyText, QtyText, SelectField, Spinner, TextField } from './ui'

const QTY = /^\d+(\.\d{1,3})?$/

/**
 * Return some items of an invoice. The server decides the exact amounts: credit against what the
 * customer still owes on the invoice first, then a refund by the chosen method.
 */
export function ReturnModal({
  saleId,
  open,
  onClose,
  onDone,
}: {
  saleId: string
  open: boolean
  onClose: () => void
  onDone: (r: ReturnResult) => void
}) {
  const { t } = useTranslation()
  const name = useLocalName()
  const errorText = useErrorText()
  const data = useQuery({ queryKey: ['returnable', saleId], queryFn: () => salesService.returnable(saleId), enabled: open })
  const [qty, setQty] = useState<Record<number, string>>({})
  const [damaged, setDamaged] = useState<Record<number, boolean>>({})
  const [reason, setReason] = useState('')
  const [method, setMethod] = useState<PaymentMethod>('cash')
  const [key, setKey] = useState(() => crypto.randomUUID())
  const [error, setError] = useState('')

  const lines = (data.data?.lines ?? []).map((l) => ({ ...l, left: Money.of(l.sold).minus(l.returned) }))
  const chosen = lines
    .map((l) => ({ l, q: (qty[l.line_no] ?? '').trim() }))
    .filter((x) => x.q !== '' && QTY.test(x.q) && !Money.of(x.q).isZero())
  const bad = lines.some((l) => {
    const q = (qty[l.line_no] ?? '').trim()
    return q !== '' && (!QTY.test(q) || Money.of(q).compare(l.left) > 0)
  })
  const estimate = chosen.reduce((s, x) => s.plus(Money.of(x.l.unit_total).times(x.q)), Money.zero())
  const owed = Money.of(data.data?.open ?? '0')
  const credit = owed.isNegative() ? Money.zero() : estimate.compare(owed) < 0 ? estimate : owed
  const refund = estimate.minus(credit)

  const save = useMutation({
    mutationFn: () =>
      salesService.returnSale({
        sale_id: saleId,
        idempotency_key: key,
        reason: reason.trim(),
        refund_method: method,
        lines: chosen.map((x) => ({ line_no: x.l.line_no, quantity: x.q, restock: !damaged[x.l.line_no] })),
      }),
    onSuccess: (r) => {
      setQty({})
      setDamaged({})
      setReason('')
      setKey(crypto.randomUUID())
      onDone(r)
    },
    onError: (e) => setError(errorText(e)),
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setError('')
    if (bad) return setError(t('errors.return_exceeds_sold'))
    if (chosen.length === 0) return setError(t('errors.return_lines_required'))
    if (reason.trim().length < 3) return setError(t('errors.reason_required'))
    save.mutate()
  }

  return (
    <Modal open={open} title={t('returns.title')} onClose={onClose}>
      {data.isPending ? (
        <Spinner />
      ) : data.isError ? (
        <Alert>{errorText(data.error)}</Alert>
      ) : (
        <form className="space-y-4" onSubmit={submit} noValidate>
          <p className="text-sm text-slate-600">{t('returns.help')}</p>
          <ul className="divide-y divide-slate-100">
            {lines.map((l) => (
              <li key={l.line_no} className="py-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-medium">{name(l.name_en, l.name_ar)}</div>
                    <p className="text-xs text-slate-500">
                      {t('returns.sold')} <QtyText value={l.sold} /> · {t('returns.returned')} <QtyText value={l.returned} />
                    </p>
                  </div>
                  {l.left.isZero() ? (
                    <span className="text-sm text-slate-500">{t('returns.allReturned')}</span>
                  ) : (
                    <div className="w-28 shrink-0">
                      <TextField
                        label={t('returns.quantity', { name: name(l.name_en, l.name_ar) })}
                        inputMode="decimal"
                        ltr
                        placeholder="0"
                        value={qty[l.line_no] ?? ''}
                        onChange={(e) => setQty({ ...qty, [l.line_no]: normalizeDigits(e.target.value) })}
                      />
                    </div>
                  )}
                </div>
                {!l.left.isZero() && (qty[l.line_no] ?? '') !== '' && (
                  <Checkbox
                    label={t('returns.damaged')}
                    checked={!!damaged[l.line_no]}
                    onChange={(e) => setDamaged({ ...damaged, [l.line_no]: e.target.checked })}
                  />
                )}
              </li>
            ))}
          </ul>

          <dl className="grid grid-cols-2 gap-y-1 rounded-lg bg-slate-50 p-3 text-sm">
            <dt className="text-slate-600">{t('returns.value')}</dt>
            <dd className="text-end font-semibold">
              <MoneyText value={estimate.toString()} />
            </dd>
            {!credit.isZero() && (
              <>
                <dt className="text-slate-600">{t('returns.credit')}</dt>
                <dd className="text-end">
                  <MoneyText value={credit.toString()} />
                </dd>
              </>
            )}
            <dt className="text-slate-600">{t('returns.refund')}</dt>
            <dd className="text-end">
              <MoneyText value={refund.toString()} />
            </dd>
          </dl>
          <p className="text-xs text-slate-500">{t('returns.estimate')}</p>

          {!refund.isZero() && (
            <SelectField label={t('returns.method')} value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
              {(['cash', 'card', 'bank_transfer'] as const).map((m) => (
                <option key={m} value={m}>
                  {t(`sales.method.${m}`)}
                </option>
              ))}
            </SelectField>
          )}
          <TextField label={t('common.reason')} value={reason} onChange={(e) => setReason(e.target.value)} />
          {error && <Alert>{error}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" loading={save.isPending} disabled={chosen.length === 0}>
              {t('returns.confirm')}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  )
}
