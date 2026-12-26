import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { AppError, isNetworkError } from '../data/api/errors'
import { searchCachedCustomers } from '../lib/offline/catalog'
import { useOnline } from '../lib/offline/hooks'
import { salesService, type Customer } from '../data/api/sales'
import type { CartCustomer } from '../domain/cart'
import { normalizeMobile } from '../domain/validation'
import { useDebounced, useErrorText } from './hooks'
import { Alert, Button, Code, Modal, Spinner, TextField } from './ui'

/** Choose a customer for a sale or proforma, or add one on the spot. */
export function CustomerPicker({
  businessId,
  open,
  canCreate,
  onClose,
  onPick,
}: {
  businessId: string
  open: boolean
  canCreate: boolean
  onClose: () => void
  onPick: (c: CartCustomer) => void
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const [text, setText] = useState('')
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState({ name: '', mobile: '', vat_number: '' })
  const [error, setError] = useState('')
  const q = useDebounced(text.trim())
  const online = useOnline()
  // Without a connection: the device's copy of the customer list (new customers need a connection).
  const list = useQuery({
    queryKey: ['customers', businessId, q, online],
    queryFn: async (): Promise<Pick<Customer, 'id' | 'name' | 'mobile' | 'vat_number' | 'is_active'>[]> => {
      const cached = async () => (await searchCachedCustomers(businessId, q, 20)).map((c) => ({ ...c, is_active: true }))
      if (!navigator.onLine) return cached()
      try {
        return await salesService.customers(businessId, q, 20)
      } catch (e) {
        if (isNetworkError(e)) return cached()
        throw e
      }
    },
    enabled: open && !adding,
    networkMode: 'always',
  })

  const pick = (c: Pick<Customer, 'id' | 'name' | 'mobile' | 'vat_number'>) => {
    onPick({ id: c.id, name: c.name, mobile: c.mobile, vat_number: c.vat_number })
    setText('')
    setAdding(false)
    onClose()
  }

  const create = useMutation({
    mutationFn: async () => {
      const mobile = form.mobile.trim() ? normalizeMobile(form.mobile) : null
      if (mobile && !/^\+[1-9]\d{6,14}$/.test(mobile)) throw new AppError('invalid_mobile')
      if (!form.name.trim()) throw new AppError('required')
      const id = await salesService.saveCustomer({
        business_id: businessId,
        name: form.name.trim(),
        mobile,
        vat_number: form.vat_number.trim() || null,
      })
      return { id, name: form.name.trim(), mobile, vat_number: form.vat_number.trim().toUpperCase() || null }
    },
    onSuccess: async (c) => {
      await qc.invalidateQueries({ queryKey: ['customers', businessId] })
      setForm({ name: '', mobile: '', vat_number: '' })
      pick(c)
    },
    onError: (e) => setError(errorText(e)),
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setError('')
    create.mutate()
  }

  return (
    <Modal open={open} title={adding ? t('customers.new') : t('pos.customer')} onClose={onClose}>
      {adding ? (
        <form onSubmit={submit} className="space-y-3" noValidate>
          {error && <Alert>{error}</Alert>}
          <TextField
            label={t('common.name')}
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            required
            autoFocus
          />
          <TextField
            label={t('common.mobile')}
            optional
            ltr
            inputMode="tel"
            value={form.mobile}
            onChange={(e) => setForm({ ...form, mobile: e.target.value })}
          />
          <TextField
            label={t('customers.vatNumber')}
            optional
            ltr
            value={form.vat_number}
            onChange={(e) => setForm({ ...form, vat_number: e.target.value })}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setAdding(false)}>
              {t('common.back')}
            </Button>
            <Button type="submit" loading={create.isPending}>
              {t('common.save')}
            </Button>
          </div>
        </form>
      ) : (
        <div className="space-y-3">
          <TextField
            label={t('customers.search')}
            value={text}
            onChange={(e) => setText(e.target.value)}
            autoFocus
            autoComplete="off"
          />
          {list.isError && <Alert>{errorText(list.error)}</Alert>}
          {list.isPending ? (
            <Spinner />
          ) : (
            <ul className="max-h-72 divide-y divide-slate-100 overflow-auto rounded-lg ring-1 ring-slate-200">
              {(list.data ?? []).filter((c) => c.is_active).length === 0 && (
                <li className="p-3 text-sm text-slate-500">{t('customers.empty')}</li>
              )}
              {(list.data ?? [])
                .filter((c) => c.is_active)
                .map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => pick(c)}
                      className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-start text-sm hover:bg-slate-50"
                    >
                      <span className="font-medium">{c.name}</span>
                      {c.mobile && <Code>{c.mobile}</Code>}
                    </button>
                  </li>
                ))}
            </ul>
          )}
          <div className="flex justify-between gap-2">
            {canCreate ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setError('')
                  setForm({
                    name: /^[+\d\s]+$/.test(text) ? '' : text,
                    mobile: /^[+\d\s]+$/.test(text) ? text : '',
                    vat_number: '',
                  })
                  setAdding(true)
                }}
              >
                {t('customers.new')}
              </Button>
            ) : (
              <span />
            )}
            <Button type="button" variant="ghost" onClick={onClose}>
              {t('common.close')}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  )
}
