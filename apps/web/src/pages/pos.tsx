import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../app/AuthProvider'
import { refreshStock, useBranches, useBusiness, useBusinessProfile, useLocalName, useTaxes, useUnits } from '../app/business'
import { AppLayout } from '../app/layouts'
import { CartLines } from '../components/CartLines'
import { DiscountField } from '../components/DiscountField'
import { CustomerPicker } from '../components/CustomerPicker'
import { useErrorText } from '../components/hooks'
import { OpenPriceModal } from '../components/OpenPriceModal'
import { ProductPicker, type PickerHandle } from '../components/ProductPicker'
import { ProformaOneOffs } from '../components/ProformaOneOffs'
import { QuickAddModal } from '../components/QuickAddModal'
import { OrderTypeBar, RestaurantMenu, type MenuPick } from '../components/RestaurantMenu'
import { KitchenPrintStatus } from '../components/KitchenPrint'
import { orderTickets } from '../lib/print/orderTickets'
import type { StationJob } from '../lib/print/kitchen'
import { SalesNav } from '../components/SalesNav'
import { SalePrint } from '../components/SalePrint'
import {
  Alert,
  Badge,
  Checkbox,
  Button,
  Card,
  EmptyState,
  Modal,
  MoneyText,
  PageHeader,
  Spinner,
  SupportText,
  Table,
  Td,
  TextField,
  Th,
} from '../components/ui'
import { AppError, isNetworkError, toAppError } from '../data/api/errors'
import {
  salesService,
  type CashSession,
  type PosButton,
  type SaleDetail,
  type SaleResult,
  type SessionSummary,
} from '../data/api/sales'
import {
  addItem,
  amountValue,
  invoiceDiscountAmount,
  setInvoiceDiscountPct,
  cartTotals,
  emptyCart,
  needsDiscountPermission,
  paymentPlan,
  proformaLine,
  toCartItem,
  toSaleLines,
  type Cart,
  type CartItemSource,
  type CartCustomer,
  type CartLine,
  type TenderLine,
} from '../domain/cart'
import { Money, normalizeDigits } from '../domain/money'
import { offlineSaleDetail } from '../domain/offlineSale'
import { localToday } from '../domain/overview'
import type { PricedCart } from '../domain/pricing'
import { cachedNames } from '../lib/offline/catalog'
import { offlineBlock } from '../lib/offline/device'
import { useLocalDevice, useOfflinePrep, useOnline } from '../lib/offline/hooks'
import { useMenu } from '../lib/offline/menu'
import { takeOrderNumber } from '../lib/orderNumber'
import { nameWithOptions, type OrderDetails } from '../domain/menu'
import { queueOfflineSale } from '../lib/offline/sync'
import { ProductSyncBar } from '../components/OfflineSync'
import type { Language } from '../i18n'

const BRANCH_KEY = 'pocketacc.posBranch'
/** Per device: print the receipt as soon as a sale completes, then start the next sale. */
const AUTO_PRINT_KEY = 'pocketacc.pos.autoPrint'
const AMOUNT = /^\d+(\.\d{1,3})?$/
const cleanAmount = (v: string) => normalizeDigits(v).replace(/[^\d.]/g, '')

/** Branches this user can sell from, and the one chosen on this device. */
function usePosBranch() {
  const { businessId, membership } = useBusiness()
  const branches = useBranches(businessId)
  const [pref, setPref] = useState(() => localStorage.getItem(BRANCH_KEY) ?? '')
  const usable = (branches.data ?? []).filter(
    (b) => b.is_active && (!membership.branch_ids || membership.branch_ids.includes(b.id)),
  )
  const branchId = usable.find((b) => b.id === pref)?.id ?? usable[0]?.id ?? ''
  const choose = (id: string) => {
    localStorage.setItem(BRANCH_KEY, id)
    setPref(id)
  }
  return { branches: usable, branchId, choose, loading: branches.isPending }
}

function useDrawer(branchId: string) {
  const { businessId } = useBusiness()
  const { session } = useAuth()
  const userId = session?.user.id ?? ''
  return useQuery({
    queryKey: ['cash-session', businessId, branchId, userId],
    queryFn: () => salesService.openSession(userId, businessId, branchId),
    enabled: Boolean(branchId && userId),
  })
}

// ---------------------------------------------------------------------------
// POS
// ---------------------------------------------------------------------------
export function PosPage() {
  const [params] = useSearchParams()
  const proformaId = params.get('proforma')
  return proformaId ? <ProformaLoader key={proformaId} id={proformaId} /> : <PosScreen initial={emptyCart()} />
}

const NO_BUTTONS: PosButton[] = []

/** "Convert at POS": load a proforma into the cart at the prices approved on it. */
function ProformaLoader({ id }: { id: string }) {
  const errorText = useErrorText()
  const name = useLocalName()
  const pf = useQuery({ queryKey: ['proforma', id], queryFn: () => salesService.proforma(id) })
  // One-off lines are matched to items first (see ProformaOneOffs).
  const [mapped, setMapped] = useState<Record<string, CartLine> | null>(null)
  if (pf.isError)
    return (
      <AppLayout>
        <Alert>{errorText(pf.error)}</Alert>
      </AppLayout>
    )
  if (!pf.data) return <Spinner />
  const { header, items } = pf.data
  const oneOffs = items.filter((i) => i.custom)
  const open = header.status !== 'converted' && header.status !== 'cancelled'
  if (oneOffs.length > 0 && open && !mapped)
    return (
      <AppLayout>
        <ProformaOneOffs number={header.number} lines={oneOffs} onDone={setMapped} />
      </AppLayout>
    )
  const cart: Cart = {
    lines: items.map((i) => mapped?.[i.id] ?? proformaLine(i, name(i.name_en, i.name_ar), `:${i.line_no}`)),
    invoice_discount: header.invoice_discount,
    customer:
      header.customer_id && header.customer_snapshot
        ? {
            id: header.customer_id,
            name: header.customer_snapshot.name,
            mobile: header.customer_snapshot.mobile,
            vat_number: header.customer_snapshot.vat_number,
          }
        : null,
    proforma_id: header.id,
  }
  return <PosScreen initial={cart} proformaNumber={header.number} proformaStatus={header.status} />
}

function PosScreen({
  initial,
  proformaNumber,
  proformaStatus,
}: {
  initial: Cart
  proformaNumber?: string
  proformaStatus?: string
}) {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { businessId, can, canWrite, membership } = useBusiness()
  const name = useLocalName()
  const restaurant = membership.edition === 'restaurant' && !proformaNumber
  const menu = useMenu(businessId, restaurant)
  const taxes = useTaxes(businessId)
  const units = useUnits(businessId)
  const profile = useBusinessProfile(businessId)
  const pos = usePosBranch()
  const drawer = useDrawer(pos.branchId)
  const [cart, setCart] = useState<Cart>(initial)
  const [picking, setPicking] = useState(false)
  const [paying, setPaying] = useState(false)
  const [opening, setOpening] = useState(false)
  const [done, setDone] = useState<{
    result: SaleResult
    detail?: SaleDetail
    order?: string
    kitchen?: StationJob[]
  } | null>(null)
  const [autoPrint, setAutoPrint] = useState(() => localStorage.getItem(AUTO_PRINT_KEY) === '1')

  const rates = Object.fromEntries((taxes.data ?? []).map((x) => [x.code, x.rate]))
  const vatRegistered = profile.data?.vat_registered ?? false
  const requireSession = profile.data?.settings?.require_cash_session !== false
  const totals = cartTotals(cart, rates, vatRegistered)
  const canDiscount = can('sale.discount')
  const discountBlocked = !canDiscount && needsDiscountPermission(cart)
  const ready = taxes.isSuccess && profile.isSuccess && units.isSuccess && Boolean(pos.branchId)
  const canSell = canWrite('sale.create')
  const finished = proformaStatus === 'converted' || proformaStatus === 'cancelled'
  // Offline selling: keep the device registered, its invoice numbers topped up and the catalog fresh.
  const online = useOnline()
  const prepError = useOfflinePrep(businessId, pos.branchId, canSell && !proformaNumber)
  const device = useLocalDevice(businessId, pos.branchId)
  const offlineIssue = offlineBlock(device)

  const [pricing, setPricing] = useState<(CartItemSource & { quantity?: string }) | null>(null)
  // Quick add: staff who sell may create a missing item here (product.quick_add).
  const [quickAdd, setQuickAdd] = useState<string | null>(null)
  const canQuickAdd = canWrite('product.quick_add') || canWrite('product.write')
  const picker = useRef<PickerHandle>(null)
  const buttons = profile.data?.settings?.pos_favourites ?? NO_BUTTONS
  // Past the plan's device limit this till cannot register, so it does not sell at all.
  const deviceRefused = prepError === 'device_limit_reached'
  const chargeDisabled =
    !ready || !canSell || deviceRefused || cart.lines.length === 0 || !totals.ok || discountBlocked || finished
  const canClear = cart.lines.length > 0 && !proformaNumber

  // Keyboard shortcuts for the cashier. Not while a window (payment, customer, ...) is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return
      const n = /^Digit([1-9])$/.exec(e.code)?.[1]
      if (e.key === 'F2') {
        e.preventDefault()
        picker.current?.focus()
      } else if (e.key === 'F4') {
        e.preventDefault()
        if (!chargeDisabled) setPaying(true)
      } else if (e.key === 'F6') {
        e.preventDefault()
        if (!finished) setPicking(true)
      } else if (e.key === 'F9') {
        e.preventDefault()
        if (canClear && window.confirm(t('pos.clearConfirm'))) setCart(emptyCart())
      } else if (e.altKey && n && buttons[Number(n) - 1]) {
        e.preventDefault()
        picker.current?.pickCode(buttons[Number(n) - 1].sku)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [chargeDisabled, finished, canClear, buttons, t])
  const onPick = (p: Parameters<Parameters<typeof ProductPicker>[0]['onPick']>[0]) => {
    const allows = units.data?.find((u) => u.id === p.unit_id)?.allows_decimal ?? false
    const item = toCartItem(p, allows)
    if (item.open_price) setPricing({ ...item, quantity: p.quantity })
    else setCart((c) => addItem(c, item, p.quantity ?? '1'))
  }

  const order: OrderDetails = cart.order ?? { type: 'takeaway', ref: '' }
  const onMenuPick = (p: MenuPick) => {
    const allows = units.data?.find((u) => u.id === p.item.unit_id)?.allows_decimal ?? false
    const item = toCartItem({ ...p.item, label: p.note ? `${p.label} — ${p.note}` : p.label, selling_price: p.price }, allows)
    const withOptions = { ...item, modifiers: p.modifiers, ...(p.note ? { note: p.note } : {}) }
    setCart((c) => addItem(c, withOptions, '1', item.open_price ? p.price : undefined))
  }

  const newSale = () => {
    setDone(null)
    if (proformaNumber) navigate('/pos', { replace: true })
    else setCart({ ...emptyCart(), ...(cart.order ? { order: { type: cart.order.type, ref: '' } } : {}) })
  }

  return (
    <AppLayout>
      <PageHeader
        title={t('pos.title')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {pos.branches.length > 1 && (
              <label className="flex items-center gap-2 text-sm text-slate-600">
                {t('pos.branchLabel')}
                <select
                  className="min-h-11 rounded-lg border border-slate-300 bg-white px-2 text-sm"
                  value={pos.branchId}
                  onChange={(e) => pos.choose(e.target.value)}
                >
                  {pos.branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {name(b.name_en, b.name_ar)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {drawer.data ? (
              <Link to="/pos/drawer" className="text-sm text-emerald-700 hover:underline">
                {t('pos.sessionOpenSince', {
                  time: new Date(drawer.data.opened_at).toLocaleTimeString(i18n.language === 'ar' ? 'ar-OM' : 'en-OM', {
                    hour: '2-digit',
                    minute: '2-digit',
                  }),
                })}
              </Link>
            ) : (
              drawer.isSuccess &&
              canSell && (
                <Button variant="secondary" onClick={() => setOpening(true)}>
                  {t('pos.openSession')}
                </Button>
              )
            )}
          </div>
        }
      />
      <SalesNav />
      {canSell && !proformaNumber && <ProductSyncBar businessId={businessId} />}
      {!online && canSell && (
        <div className="mb-3">
          {offlineIssue ? (
            <Alert tone="warning">{t(`errors.${offlineIssue}`)}</Alert>
          ) : (
            <Alert tone="info">{t('pos.offlineMode', { count: device?.numbers.length ?? 0 })}</Alert>
          )}
        </div>
      )}
      {online && deviceRefused && canSell && (
        <div className="mb-3">
          <Alert>
            <SupportText text={t('errors.device_limit_reached')} />
          </Alert>
        </div>
      )}
      {online && prepError && prepError !== 'network' && !deviceRefused && canSell && (
        <div className="mb-3">
          <Alert tone="warning">{t('pos.offlinePrepFailed', { reason: t(`errors.${prepError}`) })}</Alert>
        </div>
      )}
      {!pos.loading && !pos.branchId && <Alert>{t('errors.branch_not_in_business')}</Alert>}
      {proformaNumber && (
        <Alert tone={finished ? 'warning' : 'info'}>
          {finished ? t('errors.proforma_already_converted') : t('pos.converting', { number: proformaNumber })}
        </Alert>
      )}
      {online && drawer.isSuccess && !drawer.data && requireSession && canSell && (
        <div className="mb-3">
          <Alert tone="warning">{t('pos.sessionRequired')}</Alert>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
        <section className="space-y-3" aria-label={t('pos.title')}>
          {!proformaNumber && (
            <Card>
              <ProductPicker
                businessId={businessId}
                onPick={onPick}
                autoFocus
                handle={picker}
                onQuickAdd={canQuickAdd && canSell ? setQuickAdd : undefined}
              />
              <QuickAddModal
                businessId={businessId}
                text={quickAdd}
                onClose={() => setQuickAdd(null)}
                onAdded={(item) => {
                  setQuickAdd(null)
                  onPick(item)
                }}
              />
              {pricing && (
                <OpenPriceModal
                  label={pricing.label}
                  onClose={() => setPricing(null)}
                  onConfirm={(price) => {
                    setCart((c) => addItem(c, pricing, pricing.quantity ?? '1', price))
                    setPricing(null)
                  }}
                />
              )}
              <p className="mt-2 text-xs text-slate-500">{t('pos.scanHint')}</p>
              <p className="mt-1 hidden text-xs text-slate-500 lg:block">{t('pos.shortcuts')}</p>
            </Card>
          )}
          {restaurant && menu.data && (
            <Card>
              <RestaurantMenu businessId={businessId} menu={menu.data} onPick={onMenuPick} />
            </Card>
          )}
          {!proformaNumber && buttons.length > 0 && (
            <nav aria-label={t('pos.quickButtons')} className="grid grid-cols-3 gap-2 sm:grid-cols-4 xl:grid-cols-6">
              {buttons.map((b, i) => (
                <button
                  key={b.sku}
                  type="button"
                  onClick={() => picker.current?.pickCode(b.sku)}
                  className="min-h-14 rounded-lg bg-brand-50 px-2 py-1 text-sm font-semibold text-brand-800 ring-1 ring-brand-200 hover:bg-brand-100"
                >
                  {b.label}
                  {i < 9 && <span className="block text-[10px] font-normal text-slate-500">Alt+{i + 1}</span>}
                </button>
              ))}
            </nav>
          )}
          <CartLines cart={cart} onChange={setCart} priced={totals.ok ? totals.priced : null} canDiscount={canDiscount} />
        </section>

        <aside className="space-y-3 lg:sticky lg:top-28 lg:self-start">
          {restaurant && (
            <Card>
              <OrderTypeBar value={order} onChange={(v) => setCart((c) => ({ ...c, order: v }))} />
            </Card>
          )}
          <Card>
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs text-slate-500">{t('pos.customer')}</div>
                <div className="truncate font-medium">{cart.customer?.name ?? t('pos.walkIn')}</div>
              </div>
              <div className="flex gap-1">
                {cart.customer && (
                  <Button variant="ghost" onClick={() => setCart({ ...cart, customer: null })}>
                    {t('common.remove')}
                  </Button>
                )}
                {!finished && (
                  <Button variant="secondary" onClick={() => setPicking(true)}>
                    {cart.customer ? t('pos.changeCustomer') : t('common.select')}
                  </Button>
                )}
              </div>
            </div>
          </Card>

          <Card>
            <dl className="space-y-1.5 text-sm">
              {canDiscount && !proformaNumber && (
                <DiscountField
                  inline
                  label={t('pos.invoiceDiscount')}
                  value={cart.invoice_discount}
                  pct={Boolean(cart.invoice_discount_pct)}
                  onChange={(v) => setCart({ ...cart, invoice_discount: v })}
                  onModeChange={(pct) => setCart(setInvoiceDiscountPct(cart, pct))}
                />
              )}
              {totals.ok && (
                <>
                  <TotalRow label={t('common.subtotal')} value={totals.priced.subtotal} />
                  {!Money.of(totals.priced.discount_total).isZero() && (
                    <TotalRow label={t('pos.discount')} value={`-${totals.priced.discount_total}`} />
                  )}
                  {vatRegistered && <TotalRow label={t('common.vat')} value={totals.priced.vat_total} />}
                  <div className="flex items-baseline justify-between border-t border-slate-200 pt-2 text-xl font-bold">
                    <dt>{t('common.total')}</dt>
                    <dd>
                      <MoneyText value={totals.priced.grand_total} />
                    </dd>
                  </div>
                </>
              )}
            </dl>
            {!totals.ok && <Alert>{t(`errors.${totals.error}`)}</Alert>}
            {discountBlocked && <Alert tone="warning">{t('pos.discountLocked')}</Alert>}
            <div className="mt-3 grid gap-2">
              <Button className="min-h-14 text-base" disabled={chargeDisabled} onClick={() => setPaying(true)}>
                {t('pos.charge')} {totals.ok && <MoneyText value={totals.priced.grand_total} />}
              </Button>
              {canClear && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    if (window.confirm(t('pos.clearConfirm'))) setCart(emptyCart())
                  }}
                >
                  {t('pos.clear')}
                </Button>
              )}
            </div>
          </Card>
        </aside>
      </div>

      <CustomerPicker
        businessId={businessId}
        open={picking}
        canCreate={canWrite('customer.write')}
        onClose={() => setPicking(false)}
        onPick={(c: CartCustomer) => setCart((x) => ({ ...x, customer: c }))}
      />
      {opening && <OpenDrawerModal branchId={pos.branchId} onClose={() => setOpening(false)} />}
      {paying && totals.ok && (
        <PaymentModal
          cart={restaurant ? { ...cart, order } : cart}
          deviceCode={device?.code ?? null}
          branchId={pos.branchId}
          due={totals.priced.grand_total}
          priced={totals.priced}
          rates={rates}
          drawerOpen={Boolean(drawer.data)}
          requireSession={requireSession}
          onOpenDrawer={() => setOpening(true)}
          onClose={() => setPaying(false)}
          onChooseCustomer={() => {
            setPaying(false)
            setPicking(true)
          }}
          onDone={(result, detail, orderNumber) => {
            setPaying(false)
            setDone({ result, detail, order: orderNumber })
            // Restaurant: kitchen tickets per station, printed through the helper (works offline).
            if (restaurant && menu.data) {
              const paid = { ...cart, order }
              void orderTickets({
                businessId,
                branchId: pos.branchId,
                cart: paid,
                menu: menu.data,
                invoice: result.invoice_number,
                orderNumber: orderNumber ?? null,
              }).then((kitchen) => setDone((d) => (d && d.result.id === result.id ? { ...d, kitchen } : d)))
            }
          }}
        />
      )}
      <Modal open={Boolean(done)} title={t('pos.completed')} onClose={newSale}>
        {done && (
          <div className="space-y-4">
            <div className="rounded-xl bg-emerald-50 p-4 text-center">
              {done.order && (
                <div className="mb-2">
                  <div className="text-sm text-emerald-800">{t('restaurant.orderNumber')}</div>
                  <div className="text-5xl font-black text-emerald-900">{done.order}</div>
                </div>
              )}
              <div className="text-sm text-emerald-800">{done.result.invoice_number}</div>
              {done.detail && <div className="mt-1 text-xs font-medium text-amber-800">{t('pos.savedOffline')}</div>}
              {!Money.of(done.result.change).isZero() && (
                <>
                  <div className="mt-1 text-sm text-emerald-800">{t('pos.changeDue')}</div>
                  <div className="text-3xl font-bold text-emerald-900">
                    <MoneyText value={done.result.change} />
                  </div>
                </>
              )}
            </div>
            {done.kitchen && <KitchenPrintStatus key={done.result.id} jobs={done.kitchen} />}
            <SalePrint
              businessId={businessId}
              saleId={done.result.id}
              detail={done.detail}
              compact
              autoPrint={autoPrint}
              onPrinted={newSale}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Checkbox
                label={t('pos.autoPrint')}
                checked={autoPrint}
                onChange={(e) => {
                  localStorage.setItem(AUTO_PRINT_KEY, e.target.checked ? '1' : '0')
                  setAutoPrint(e.target.checked)
                }}
              />
              <Button onClick={newSale} autoFocus>
                {t('pos.newSale')}
              </Button>
            </div>
          </div>
        )}
      </Modal>
      {!ready && (taxes.isPending || profile.isPending) && <Spinner />}
    </AppLayout>
  )
}

function TotalRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between">
      <dt className="text-slate-600">{label}</dt>
      <dd>
        <MoneyText value={value} />
      </dd>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Payment
// ---------------------------------------------------------------------------
const methods: TenderLine['method'][] = ['cash', 'card', 'bank_transfer']

/** Bank-note shortcuts: the exact amount and the next round amounts above it. */
function quickCash(due: string): string[] {
  const n = Number(due)
  const out = new Set<string>([Money.of(due).toString()])
  for (const step of [1, 5, 10, 20, 50]) {
    const v = Math.ceil(n / step) * step
    if (v > n) out.add(Money.of(String(v)).toString())
  }
  return [...out].slice(0, 5)
}

function PaymentModal({
  cart,
  deviceCode,
  branchId,
  due,
  priced,
  rates,
  drawerOpen,
  requireSession,
  onOpenDrawer,
  onChooseCustomer,
  onClose,
  onDone,
}: {
  cart: Cart
  deviceCode: string | null
  branchId: string
  due: string
  priced: PricedCart
  rates: Record<string, string>
  drawerOpen: boolean
  requireSession: boolean
  onOpenDrawer: () => void
  onChooseCustomer: () => void
  onClose: () => void
  onDone: (r: SaleResult, offlineDetail?: SaleDetail, orderNumber?: string) => void
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId } = useBusiness()
  const { session } = useAuth()
  const online = useOnline()
  const [tenders, setTenders] = useState<TenderLine[]>([{ method: 'cash', amount: due }])
  // One id + idempotency key per payment attempt, so a retry after a timeout never sells twice.
  const [ids] = useState(() => ({ id: crypto.randomUUID(), key: crypto.randomUUID() }))
  // Restaurant: the order number is taken once per payment window, so a retry keeps it.
  const [orderNumber] = useState(() => (cart.order ? takeOrderNumber(businessId, deviceCode) : undefined))
  const [error, setError] = useState('')

  const safe = tenders.map((x) => ({ ...x, amount: AMOUNT.test(amountValue(x.amount)) ? amountValue(x.amount) : '0' }))
  const plan = paymentPlan(due, safe)
  const hasCash = plan.payments.some((p) => p.method === 'cash')
  // Offline, cash is not tied to a drawer (the server records it when the sale syncs).
  const needsDrawer = hasCash && requireSession && !drawerOpen && online
  const onCredit = !Money.of(plan.remaining).isZero()
  const blocked = Boolean(plan.error) || needsDrawer || (onCredit && !cart.customer)

  const sale = useMutation({
    // Runs without a connection too: the sale is then queued on this device.
    networkMode: 'always',
    mutationFn: async (): Promise<{ r: SaleResult; detail?: SaleDetail }> => {
      const input = {
        id: ids.id,
        idempotency_key: ids.key,
        business_id: businessId,
        branch_id: branchId,
        customer_id: cart.customer?.id ?? null,
        proforma_id: cart.proforma_id,
        invoice_discount: invoiceDiscountAmount(cart),
        expected_total: due,
        lines: toSaleLines(cart),
        payments: plan.payments,
        ...(cart.order
          ? { order_type: cart.order.type, order_number: orderNumber, order_ref: cart.order.ref.trim() || undefined }
          : {}),
      }
      // Same sale id and idempotency key: if the online attempt did reach the server, the
      // queued copy is recognised there and never sold twice.
      const offline = async () => {
        if (cart.proforma_id) throw new AppError('offline_proforma')
        const now = new Date()
        const r = await queueOfflineSale(input, {
          grand_total: due,
          change: plan.change,
          user_id: session?.user.id ?? '',
          now,
        })
        const names = (await cachedNames(businessId, cart.lines)).map((n, i) => {
          const mods = cart.lines[i].modifiers ?? []
          if (!n || mods.length === 0) return n
          return {
            ...n,
            name_en: nameWithOptions(n.name_en, mods),
            name_ar: n.name_ar ? nameWithOptions(n.name_ar, mods, 'ar') : null,
          }
        })
        const detail = offlineSaleDetail({
          id: r.id,
          invoice_number: r.invoice_number,
          business_id: businessId,
          branch_id: branchId,
          created_at: now.toISOString(),
          business_date: localToday(now),
          cart,
          priced,
          rates,
          plan,
          names,
          ...(cart.order && orderNumber
            ? { order: { type: cart.order.type, number: orderNumber, ref: cart.order.ref.trim() || null } }
            : {}),
        })
        return { r, detail }
      }
      if (!navigator.onLine) return offline()
      try {
        return { r: await salesService.createSale(input) }
      } catch (e) {
        if (isNetworkError(e)) return offline()
        throw e
      }
    },
    onSuccess: async ({ r, detail }) => {
      const refresh = Promise.all([
        qc.invalidateQueries({ queryKey: ['sales', businessId] }),
        refreshStock(qc, businessId),
        qc.invalidateQueries({ queryKey: ['proformas', businessId] }),
      ])
      // Offline, refetches wait for the connection: do not hold the receipt for them.
      if (!detail) await refresh
      onDone(r, detail, orderNumber)
    },
    onError: async (e) => {
      if (toAppError(e).key === 'totals_mismatch') await qc.invalidateQueries({ queryKey: ['picker', businessId] })
      setError(errorText(e))
    },
  })

  const update = (i: number, patch: Partial<TenderLine>) => setTenders(tenders.map((x, j) => (j === i ? { ...x, ...patch } : x)))

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setError('')
    if (!blocked && !sale.isPending) sale.mutate()
  }

  // Start in the first amount box (after the dialog has opened, so the focus is not lost):
  // the cashier types the cash received and presses Enter.
  const tenderList = useRef<HTMLUListElement>(null)
  useEffect(() => {
    tenderList.current?.querySelector('input')?.focus()
  }, [])

  return (
    <Modal open title={t('pos.payment')} onClose={onClose}>
      <form
        onSubmit={submit}
        className="space-y-4"
        noValidate
        // Enter completes the sale from anywhere in the form (the payment method buttons too).
        onKeyDown={(e) => {
          const el = e.target as HTMLElement
          if (e.key === 'Enter' && el.getAttribute('role') === 'radio') {
            e.preventDefault()
            e.currentTarget.requestSubmit()
          }
        }}
      >
        <div className="rounded-xl bg-slate-50 p-3 text-center">
          <div className="text-sm text-slate-600">{t('pos.amountDue')}</div>
          <div className="text-3xl font-bold">
            <MoneyText value={due} />
          </div>
        </div>

        <ul ref={tenderList} className="space-y-3">
          {tenders.map((x, i) => (
            <li key={i} className="space-y-2 rounded-xl p-3 ring-1 ring-slate-200">
              <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={t('pos.payment')}>
                {methods.map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={x.method === m}
                    onClick={() => update(i, { method: m })}
                    className={`min-h-11 rounded-lg px-3 text-sm font-medium ring-1 ${
                      x.method === m ? 'bg-brand-50 text-brand-800 ring-brand-600' : 'text-slate-700 ring-slate-300'
                    }`}
                  >
                    {t(`sales.method.${m}`)}
                  </button>
                ))}
                {tenders.length > 1 && (
                  <button
                    type="button"
                    className="ms-auto min-h-11 px-2 text-sm text-red-700"
                    onClick={() => setTenders(tenders.filter((_, j) => j !== i))}
                  >
                    {t('common.remove')}
                  </button>
                )}
              </div>
              <TextField
                label={x.method === 'cash' ? t('pos.tendered') : t('pos.paid')}
                inputMode="decimal"
                value={x.amount}
                onChange={(e) => update(i, { amount: cleanAmount(e.target.value) })}
                onFocus={(e) => e.target.select()}
                ltr
              />
              {x.method === 'cash' && (
                <div className="flex flex-wrap gap-1">
                  {quickCash(due).map((v) => (
                    <button
                      key={v}
                      type="button"
                      className="min-h-11 rounded-lg px-3 text-sm ring-1 ring-slate-300 hover:bg-slate-50"
                      onClick={() => update(i, { amount: v })}
                    >
                      <MoneyText value={v} />
                    </button>
                  ))}
                </div>
              )}
              {x.method !== 'cash' && (
                <TextField
                  label={t('pos.reference')}
                  optional
                  value={x.reference ?? ''}
                  onChange={(e) => update(i, { reference: e.target.value })}
                  ltr
                />
              )}
            </li>
          ))}
        </ul>
        {tenders.length < 4 && (
          <Button
            type="button"
            variant="secondary"
            onClick={() => setTenders([...tenders, { method: 'card', amount: plan.remaining === '0.000' ? '' : plan.remaining }])}
          >
            + {t('pos.addPayment')}
          </Button>
        )}
        {!onCredit && (
          <Button type="button" variant="ghost" onClick={() => setTenders([{ method: 'cash', amount: '' }])}>
            {t('pos.sellOnCredit')}
          </Button>
        )}

        <dl className="space-y-1 text-sm">
          <TotalRow label={t('pos.paid')} value={plan.paid} />
          {onCredit && <TotalRow label={t('pos.remaining')} value={plan.remaining} />}
          {!Money.of(plan.change).isZero() && (
            <div className="flex items-baseline justify-between text-lg font-bold text-emerald-800">
              <dt>{t('pos.change')}</dt>
              <dd>
                <MoneyText value={plan.change} />
              </dd>
            </div>
          )}
        </dl>

        {plan.error && <Alert>{t(`errors.${plan.error}`)}</Alert>}
        {onCredit &&
          (cart.customer ? (
            <Alert tone="info">{t('pos.creditBalance', { amount: plan.remaining })}</Alert>
          ) : (
            <Alert tone="warning">
              {t('pos.creditNeedsCustomer')}{' '}
              <button type="button" className="font-semibold underline" onClick={onChooseCustomer}>
                {t('pos.chooseCustomer')}
              </button>
            </Alert>
          ))}
        {needsDrawer && (
          <Alert tone="warning">
            {t('pos.sessionRequired')}{' '}
            <button type="button" className="font-semibold underline" onClick={onOpenDrawer}>
              {t('pos.openSession')}
            </button>
          </Alert>
        )}
        {error && <Alert>{error}</Alert>}

        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" className="min-h-12" disabled={blocked} loading={sale.isPending}>
            {t('pos.complete')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

// ---------------------------------------------------------------------------
// Cash drawer
// ---------------------------------------------------------------------------
function OpenDrawerModal({ branchId, onClose }: { branchId: string; onClose: () => void }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId } = useBusiness()
  const [amount, setAmount] = useState('')
  const [error, setError] = useState('')
  const open = useMutation({
    mutationFn: () => salesService.startSession(businessId, branchId, Money.of(amount || '0').toString()),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['cash-session', businessId] })
      onClose()
    },
    onError: (e) => setError(errorText(e)),
  })
  return (
    <Modal open title={t('pos.openSession')} onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          setError('')
          if (amount && !AMOUNT.test(amount)) return setError(t('errors.invalid_amount'))
          open.mutate()
        }}
      >
        {error && <Alert>{error}</Alert>}
        <TextField
          label={t('pos.openingFloat')}
          inputMode="decimal"
          value={amount}
          placeholder="0.000"
          onChange={(e) => setAmount(cleanAmount(e.target.value))}
          autoFocus
          ltr
        />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" loading={open.isPending}>
            {t('pos.openSession')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

function SummaryList({ s }: { s: SessionSummary }) {
  const { t } = useTranslation()
  const rows: [string, string][] = [
    [t('sessions.openingFloat'), s.opening_float],
    [t('sessions.cashSales'), s.cash_sales],
    [t('sessions.cashRefunds'), s.cash_refunds],
    [t('sessions.expected'), s.expected_cash],
    [t('sessions.card'), s.card],
    [t('sessions.bankTransfer'), s.bank_transfer],
    [t('sessions.onCredit'), s.on_credit],
    [t('sessions.netSales'), s.net_sales],
  ]
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-slate-600">{label}</dt>
          <dd className="text-end">
            <MoneyText value={value} />
          </dd>
        </div>
      ))}
      <dt className="text-slate-600">{t('sessions.invoices')}</dt>
      <dd className="text-end tabular-nums">{s.invoices}</dd>
      <dt className="text-slate-600">{t('sessions.creditNotes')}</dt>
      <dd className="text-end tabular-nums">{s.credit_notes}</dd>
      {s.counted_cash !== null && (
        <>
          <dt className="text-slate-600">{t('sessions.counted')}</dt>
          <dd className="text-end">
            <MoneyText value={s.counted_cash} />
          </dd>
          <dt className="font-semibold">{t('sessions.variance')}</dt>
          <dd className="text-end font-semibold">
            <MoneyText value={s.variance} />
          </dd>
        </>
      )}
    </dl>
  )
}

export function CashDrawerPage() {
  const { t, i18n } = useTranslation()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId, can, canWrite } = useBusiness()
  const pos = usePosBranch()
  const drawer = useDrawer(pos.branchId)
  const [counted, setCounted] = useState('')
  const [notes, setNotes] = useState('')
  const [error, setError] = useState('')
  const [closed, setClosed] = useState<SessionSummary | null>(null)
  const [opening, setOpening] = useState(false)
  const [view, setView] = useState<CashSession | null>(null)
  const summary = useQuery({
    queryKey: ['cash-summary', drawer.data?.id],
    queryFn: () => salesService.sessionSummary(drawer.data!.id),
    enabled: Boolean(drawer.data),
  })
  const history = useQuery({
    queryKey: ['cash-sessions', businessId],
    queryFn: () => salesService.sessions(businessId),
  })
  const viewSummary = useQuery({
    queryKey: ['cash-summary', view?.id],
    queryFn: () => salesService.sessionSummary(view!.id),
    enabled: Boolean(view),
  })
  const close = useMutation({
    mutationFn: () => salesService.closeSession(drawer.data!.id, Money.of(counted).toString(), notes),
    onSuccess: async (s) => {
      setClosed(s)
      setCounted('')
      setNotes('')
      await qc.invalidateQueries({ queryKey: ['cash-session', businessId] })
      await qc.invalidateQueries({ queryKey: ['cash-sessions', businessId] })
    },
    onError: (e) => setError(errorText(e)),
  })
  const lang = i18n.language as Language
  const time = (iso: string) =>
    new Date(iso).toLocaleString(lang === 'ar' ? 'ar-OM' : 'en-OM', { dateStyle: 'medium', timeStyle: 'short' })

  return (
    <AppLayout>
      <PageHeader title={t('sessions.title')} />
      <SalesNav />
      {closed && (
        <div className="mb-4">
          <Alert tone="success">{t('sessions.closed', { variance: closed.variance ?? '0.000' })}</Alert>
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <h2 className="mb-3 text-lg font-semibold">{t('sessions.current')}</h2>
          {drawer.isPending ? (
            <Spinner />
          ) : !drawer.data ? (
            <div className="space-y-3">
              <p className="text-sm text-slate-600">{t('sessions.none')}</p>
              {canWrite('sale.create') && <Button onClick={() => setOpening(true)}>{t('pos.openSession')}</Button>}
            </div>
          ) : (
            <div className="space-y-4">
              <p className="text-sm text-slate-600">
                {t('sessions.openedAt')}: {time(drawer.data.opened_at)}
              </p>
              {summary.data ? <SummaryList s={summary.data} /> : <Spinner />}
              <form
                className="space-y-3 border-t border-slate-200 pt-3"
                onSubmit={(e) => {
                  e.preventDefault()
                  setError('')
                  if (!AMOUNT.test(counted)) return setError(t('errors.invalid_amount'))
                  close.mutate()
                }}
              >
                <p className="text-sm text-slate-600">{t('sessions.closeHelp')}</p>
                {error && <Alert>{error}</Alert>}
                <TextField
                  label={t('sessions.counted')}
                  inputMode="decimal"
                  value={counted}
                  onChange={(e) => setCounted(cleanAmount(e.target.value))}
                  ltr
                />
                <TextField label={t('common.notes')} optional value={notes} onChange={(e) => setNotes(e.target.value)} />
                <Button type="submit" loading={close.isPending}>
                  {t('sessions.close')}
                </Button>
              </form>
            </div>
          )}
        </Card>
        {closed && (
          <Card>
            <h2 className="mb-3 text-lg font-semibold">{t('sessions.viewSummary')}</h2>
            <SummaryList s={closed} />
          </Card>
        )}
      </div>

      <h2 className="mb-2 mt-6 text-lg font-semibold">{t('sessions.history')}</h2>
      {history.isError && <Alert>{errorText(history.error)}</Alert>}
      {history.data && history.data.length === 0 && <EmptyState>{t('sessions.emptyHistory')}</EmptyState>}
      {history.data && history.data.length > 0 && (
        <Table>
          <thead>
            <tr>
              <Th>{t('sessions.openedAt')}</Th>
              <Th>{t('sessions.closedAt')}</Th>
              <Th end>{t('sessions.openingFloat')}</Th>
              <Th end>{t('sessions.expected')}</Th>
              <Th end>{t('sessions.counted')}</Th>
              <Th end>{t('sessions.variance')}</Th>
              <Th />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {history.data.map((s) => (
              <tr key={s.id}>
                <Td>{time(s.opened_at)}</Td>
                <Td>{s.closed_at ? time(s.closed_at) : <Badge tone="green">{t('sessions.open')}</Badge>}</Td>
                <Td end>
                  <MoneyText value={s.opening_float} />
                </Td>
                <Td end>
                  <MoneyText value={s.expected_cash} />
                </Td>
                <Td end>
                  <MoneyText value={s.counted_cash} />
                </Td>
                <Td end className={s.variance && Money.of(s.variance).isNegative() ? 'text-red-700' : ''}>
                  <MoneyText value={s.variance} />
                </Td>
                <Td end>
                  {(can('sale.view_all') || s.closed_at) && (
                    <Button variant="ghost" onClick={() => setView(s)}>
                      {t('sessions.viewSummary')}
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {opening && <OpenDrawerModal branchId={pos.branchId} onClose={() => setOpening(false)} />}
      <Modal open={Boolean(view)} title={t('sessions.viewSummary')} onClose={() => setView(null)}>
        {viewSummary.isError && <Alert>{errorText(viewSummary.error)}</Alert>}
        {viewSummary.data ? <SummaryList s={viewSummary.data} /> : !viewSummary.isError && <Spinner />}
        <div className="flex justify-end">
          <Button variant="secondary" onClick={() => setView(null)}>
            {t('common.close')}
          </Button>
        </div>
      </Modal>
    </AppLayout>
  )
}
