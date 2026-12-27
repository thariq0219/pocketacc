import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../app/AuthProvider'
import { refreshStock, useBranches, useBusiness, useBusinessProfile, useLocalName, useTaxes, useUnits } from '../app/business'
import { AppLayout } from '../app/layouts'
import { CartLines } from '../components/CartLines'
import { CustomerPicker } from '../components/CustomerPicker'
import { useErrorText } from '../components/hooks'
import { OpenPriceModal } from '../components/OpenPriceModal'
import { ProductPicker } from '../components/ProductPicker'
import { SalesNav } from '../components/SalesNav'
import { DiscountField } from '../components/DiscountField'
import { Alert, Button, Card, MoneyText, PageHeader, Spinner, SupportText, TextArea, TextField } from '../components/ui'
import { useDeviceRegistration } from '../lib/offline/hooks'
import { toAppError } from '../data/api/errors'
import { salesService } from '../data/api/sales'
import {
  addItem,
  amountValue,
  invoiceDiscountAmount,
  setInvoiceDiscountPct,
  cartTotals,
  emptyCart,
  needsDiscountPermission,
  paymentPlan,
  toCartItem,
  toSaleLines,
  type Cart,
  type CartItemSource,
} from '../domain/cart'
import { Money, normalizeDigits } from '../domain/money'

/**
 * Traditional sales invoice: a form for staff who invoice from the office or warehouse
 * (customer first, then lines, then payment terms). Same server rules as the POS.
 */
type Terms = 'credit' | 'cash' | 'card' | 'bank_transfer'
const AMOUNT = /^\d+(\.\d{1,3})?$/
const clean = (v: string) => normalizeDigits(v).replace(/[^\d.]/g, '')

export function SalesInvoicePage() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const errorText = useErrorText()
  const { session } = useAuth()
  const { businessId, membership, can, canWrite } = useBusiness()
  const name = useLocalName()
  const taxes = useTaxes(businessId)
  const units = useUnits(businessId)
  const profile = useBusinessProfile(businessId)
  const branches = useBranches(businessId)

  const [cart, setCart] = useState<Cart>(emptyCart)
  const [notes, setNotes] = useState('')
  const [branchId, setBranchId] = useState('')
  const [terms, setTerms] = useState<Terms>('credit')
  const [amount, setAmount] = useState('')
  const [reference, setReference] = useState('')
  const [picking, setPicking] = useState(false)
  const [pricing, setPricing] = useState<CartItemSource | null>(null)
  const [error, setError] = useState('')
  // One id + idempotency key per invoice, so a retry after a timeout never invoices twice.
  const [ids, setIds] = useState(() => ({ id: crypto.randomUUID(), key: crypto.randomUUID() }))

  const usable = (branches.data ?? []).filter(
    (b) => b.is_active && (!membership.branch_ids || membership.branch_ids.includes(b.id)),
  )
  const branch = branchId || usable[0]?.id || ''
  // Each device that sells is one of the plan's devices (the same limit as the till).
  const deviceError = useDeviceRegistration(businessId, branch || undefined, canWrite('sale.create'))
  const userId = session?.user.id ?? ''
  const drawer = useQuery({
    queryKey: ['cash-session', businessId, branch, userId],
    queryFn: () => salesService.openSession(userId, businessId, branch),
    enabled: Boolean(branch && userId),
  })

  const rates = Object.fromEntries((taxes.data ?? []).map((x) => [x.code, x.rate]))
  const totals = cartTotals(cart, rates, profile.data?.vat_registered ?? false)
  const due = totals.ok ? totals.priced.grand_total : '0.000'
  const canDiscount = can('sale.discount')
  const discountBlocked = !canDiscount && needsDiscountPermission(cart)
  const requireSession = profile.data?.settings?.require_cash_session !== false

  const paid = terms === 'credit' ? '0' : amount === '' ? due : AMOUNT.test(amountValue(amount)) ? amountValue(amount) : '0'
  const plan = paymentPlan(due, terms === 'credit' ? [] : [{ method: terms, amount: paid, reference }])
  const onCredit = !Money.of(plan.remaining).isZero()
  const needsDrawer = terms === 'cash' && requireSession && !drawer.data
  const problems = [
    cart.lines.length === 0 && t('invoice.noLines'),
    !totals.ok && t(`errors.${totals.error}`),
    discountBlocked && t('pos.discountLocked'),
    plan.error && t(`errors.${plan.error}`),
    onCredit && !cart.customer && t('pos.creditNeedsCustomer'),
  ].filter(Boolean) as string[]

  const save = useMutation({
    mutationFn: () =>
      salesService.createSale({
        id: ids.id,
        idempotency_key: ids.key,
        business_id: businessId,
        branch_id: branch,
        customer_id: cart.customer?.id ?? null,
        proforma_id: null,
        invoice_discount: invoiceDiscountAmount(cart),
        expected_total: due,
        notes,
        lines: toSaleLines(cart),
        payments: plan.payments,
      }),
    onSuccess: async (r) => {
      await Promise.all([qc.invalidateQueries({ queryKey: ['sales', businessId] }), refreshStock(qc, businessId)])
      navigate(`/sales/${r.id}`)
    },
    onError: async (e) => {
      if (toAppError(e).key === 'totals_mismatch') await qc.invalidateQueries({ queryKey: ['picker', businessId] })
      setError(errorText(e))
    },
  })

  const onPick = (p: Parameters<Parameters<typeof ProductPicker>[0]['onPick']>[0]) => {
    const allows = units.data?.find((u) => u.id === p.unit_id)?.allows_decimal ?? false
    const item = toCartItem(p, allows)
    if (item.open_price) setPricing(item)
    else setCart((c) => addItem(c, item))
  }

  if (taxes.isPending || profile.isPending || units.isPending) return <Spinner />
  const writable = canWrite('sale.create') && deviceError !== 'device_limit_reached'

  return (
    <AppLayout>
      <PageHeader title={t('invoice.title')} />
      <SalesNav />
      {deviceError === 'device_limit_reached' ? (
        <div className="mb-3">
          <Alert>
            <SupportText text={t('errors.device_limit_reached')} />
          </Alert>
        </div>
      ) : (
        !writable && (
          <div className="mb-3">
            <Alert tone="warning">{t('invoice.readOnly')}</Alert>
          </div>
        )
      )}

      <Card className="mb-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <div className="text-sm text-slate-700">{t('pos.customer')}</div>
            <div className="mt-1 flex min-h-11 items-center justify-between gap-2 rounded-lg px-3 ring-1 ring-slate-300">
              <span className="truncate font-medium">{cart.customer?.name ?? t('pos.walkIn')}</span>
              <Button variant="ghost" onClick={() => setPicking(true)}>
                {cart.customer ? t('pos.changeCustomer') : t('common.select')}
              </Button>
            </div>
          </div>
          {usable.length > 1 ? (
            <label className="block text-sm">
              <span className="text-slate-700">{t('common.branch')}</span>
              <select
                className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2"
                value={branch}
                onChange={(e) => setBranchId(e.target.value)}
              >
                {usable.map((b) => (
                  <option key={b.id} value={b.id}>
                    {name(b.name_en, b.name_ar)}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <div />
          )}
          <TextArea
            label={t('common.notes')}
            optional
            maxLength={500}
            rows={1}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
        <section className="space-y-3">
          {writable && (
            <Card>
              <ProductPicker businessId={businessId} onPick={onPick} autoFocus />
              {pricing && (
                <OpenPriceModal
                  label={pricing.label}
                  onClose={() => setPricing(null)}
                  onConfirm={(price) => {
                    setCart((c) => addItem(c, pricing, '1', price))
                    setPricing(null)
                  }}
                />
              )}
            </Card>
          )}
          <CartLines cart={cart} onChange={setCart} priced={totals.ok ? totals.priced : null} canDiscount={canDiscount} />
        </section>

        <aside className="space-y-3 lg:sticky lg:top-28 lg:self-start">
          <Card>
            {canDiscount && (
              <div className="mb-3">
                <DiscountField
                  label={t('pos.invoiceDiscount')}
                  value={cart.invoice_discount}
                  pct={Boolean(cart.invoice_discount_pct)}
                  onChange={(v) => setCart({ ...cart, invoice_discount: v })}
                  onModeChange={(pct) => setCart(setInvoiceDiscountPct(cart, pct))}
                />
              </div>
            )}
            {totals.ok && (
              <dl className="space-y-1 text-sm">
                <div className="flex justify-between">
                  <dt className="text-slate-600">{t('common.subtotal')}</dt>
                  <dd>
                    <MoneyText value={totals.priced.subtotal} />
                  </dd>
                </div>
                {!Money.of(totals.priced.discount_total).isZero() && (
                  <div className="flex justify-between">
                    <dt className="text-slate-600">{t('pos.discount')}</dt>
                    <dd>
                      <MoneyText value={totals.priced.discount_total} />
                    </dd>
                  </div>
                )}
                <div className="flex justify-between">
                  <dt className="text-slate-600">{t('common.vat')}</dt>
                  <dd>
                    <MoneyText value={totals.priced.vat_total} />
                  </dd>
                </div>
                <div className="flex justify-between border-t border-slate-200 pt-1 text-lg font-bold">
                  <dt>{t('common.total')}</dt>
                  <dd>
                    <MoneyText value={due} />
                  </dd>
                </div>
              </dl>
            )}
          </Card>

          <Card>
            <h2 className="mb-2 font-semibold">{t('invoice.paymentTerms')}</h2>
            <div className="grid grid-cols-2 gap-1" role="radiogroup" aria-label={t('invoice.paymentTerms')}>
              {(['credit', 'cash', 'card', 'bank_transfer'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={terms === m}
                  onClick={() => setTerms(m)}
                  className={`min-h-11 rounded-lg px-2 text-sm font-medium ring-1 ${
                    terms === m ? 'bg-brand-50 text-brand-800 ring-brand-600' : 'text-slate-700 ring-slate-300'
                  }`}
                >
                  {m === 'credit' ? t('invoice.onCredit') : t(`sales.method.${m}`)}
                </button>
              ))}
            </div>
            {terms !== 'credit' && (
              <div className="mt-3 space-y-3">
                <TextField
                  label={t('invoice.amountReceived')}
                  hint={t('invoice.amountHint')}
                  inputMode="decimal"
                  value={amount}
                  placeholder={due}
                  onChange={(e) => setAmount(clean(e.target.value))}
                  ltr
                />
                {terms !== 'cash' && (
                  <TextField
                    label={t('pos.reference')}
                    optional
                    value={reference}
                    onChange={(e) => setReference(e.target.value)}
                    ltr
                  />
                )}
              </div>
            )}
            {onCredit && cart.customer && totals.ok && cart.lines.length > 0 && (
              <div className="mt-3">
                <Alert tone="info">{t('pos.creditBalance', { amount: plan.remaining })}</Alert>
              </div>
            )}
            {needsDrawer && (
              <div className="mt-3">
                <Alert tone="warning">
                  {t('pos.sessionRequired')}{' '}
                  <Link to="/pos/drawer" className="font-semibold underline">
                    {t('pos.openSession')}
                  </Link>
                </Alert>
              </div>
            )}
            {cart.lines.length > 0 && problems.length > 0 && (
              <ul className="mt-3 list-disc space-y-1 ps-5 text-sm text-amber-800">
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
            {error && (
              <div className="mt-3">
                <Alert>{error}</Alert>
              </div>
            )}
            <div className="mt-4 grid gap-2">
              <Button
                className="min-h-12"
                disabled={!writable || problems.length > 0 || needsDrawer || !branch}
                loading={save.isPending}
                onClick={() => {
                  setError('')
                  save.mutate()
                }}
              >
                {t('invoice.save')}
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setCart(emptyCart())
                  setNotes('')
                  setAmount('')
                  setReference('')
                  setError('')
                  setIds({ id: crypto.randomUUID(), key: crypto.randomUUID() })
                }}
              >
                {t('invoice.clear')}
              </Button>
            </div>
          </Card>
        </aside>
      </div>

      <CustomerPicker
        businessId={businessId}
        open={picking}
        canCreate={canWrite('customer.write')}
        onPick={(c) => setCart((x) => ({ ...x, customer: c }))}
        onClose={() => setPicking(false)}
      />
    </AppLayout>
  )
}
