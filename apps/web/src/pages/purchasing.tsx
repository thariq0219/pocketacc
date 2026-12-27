import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { refreshStock, useBranches, useBusiness, useLocalName, useSuppliers, useTaxes } from '../app/business'
import { useAuth } from '../app/AuthProvider'
import { AppLayout } from '../app/layouts'
import { useErrorText } from '../components/hooks'
import { PaymentVoucherModal } from '../components/PaymentVoucherModal'
import { ProductPicker } from '../components/ProductPicker'
import { PurchaseAttachments } from '../components/PurchaseAttachments'
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Code,
  EmptyState,
  Modal,
  MoneyText,
  PageHeader,
  QtyText,
  SelectField,
  Spinner,
  SubNav,
  Table,
  Td,
  TextArea,
  TextField,
  Th,
} from '../components/ui'
import type { Tone } from '../components/status'
import { catalogService } from '../data/api/catalog'
import { AppError } from '../data/api/errors'
import {
  purchasingService,
  type PoLine,
  type PoStatus,
  type PurchaseLine,
  type PurchaseStatus,
  type Supplier,
} from '../data/api/purchasing'
import { lineAmounts, parseDecimal, sumLines } from '../domain/lines'
import { Money } from '../domain/money'
import { normalizeMobile, normalizeVatNumber, validVatNumber } from '../domain/validation'
import { formatDate } from '../i18n/format'
import { cachedNames } from '../lib/offline/catalog'
import { cachedHeaders, cachedPurchase, orOfflineCopy } from '../lib/offline/recentSales'
import type { Language } from '../i18n'

const statusTone: Record<PurchaseStatus | PoStatus, Tone> = {
  draft: 'slate',
  posted: 'green',
  cancelled: 'red',
  ordered: 'sky',
  partially_received: 'amber',
  received: 'green',
}

function PurchasingNav() {
  const { t } = useTranslation()
  const { can } = useBusiness()
  const items = []
  if (can('purchase.receive') || can('purchase.write'))
    items.push({ to: '/purchases', label: t('purchasing.purchases'), end: true })
  if (can('purchase.write')) items.push({ to: '/purchases/orders', label: t('purchasing.orders'), end: false })
  // Running costs (rent, salaries, utilities) are recorded as bills, not purchases.
  if (can('purchase.write')) items.push({ to: '/bills', label: t('nav.bills'), end: false })
  if (can('supplier.write') || can('purchase.write')) items.push({ to: '/suppliers', label: t('suppliers.title'), end: false })
  return <SubNav items={items} />
}

const today = () => new Date().toISOString().slice(0, 10)

// ---------------------------------------------------------------------------
// Suppliers
// ---------------------------------------------------------------------------
type SupplierForm = Omit<Supplier, 'id' | 'business_id' | 'payment_terms_days'> & { id?: string; payment_terms_days: string }

export function SuppliersPage() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId, canWrite, can } = useBusiness()
  const suppliers = useSuppliers(businessId)
  const balances = useQuery({
    queryKey: ['supplier-balances', businessId],
    queryFn: () => purchasingService.balances(businessId),
    enabled: can('purchase.write'),
  })
  const [edit, setEdit] = useState<SupplierForm | null>(null)
  const [pay, setPay] = useState<Supplier | null>(null)
  const [voucher, setVoucher] = useState<string | null>(null)
  const [error, setError] = useState('')
  const balanceOf = (id: string) => balances.data?.find((b) => b.supplier_id === id)
  // The built-in "Paid directly" supplier holds costs recorded without one; it is not a real supplier.
  const listed = (suppliers.data ?? []).filter((s) => !s.is_system)

  const save = useMutation({
    mutationFn: async () => {
      const f = edit!
      const mobile = f.mobile ? normalizeMobile(f.mobile) : null
      if (f.mobile && !mobile) throw new AppError('invalid_mobile')
      const vatNumber = normalizeVatNumber(f.vat_number ?? '')
      if (vatNumber && !validVatNumber(vatNumber)) throw new AppError('invalid_vat_number')
      await purchasingService.saveSupplier({
        id: f.id,
        business_id: businessId,
        name: f.name.trim(),
        contact_person: f.contact_person?.trim() || null,
        mobile,
        email: f.email?.trim() || null,
        vat_number: vatNumber || null,
        payment_terms_days: Number(f.payment_terms_days || 0),
        notes: f.notes?.trim() || null,
        is_active: f.is_active,
      })
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['suppliers', businessId] })
      setEdit(null)
    },
    onError: (e) => setError(errorText(e)),
  })

  const open = (s?: Supplier) => {
    setError('')
    setEdit(
      s
        ? { ...s, payment_terms_days: String(s.payment_terms_days) }
        : {
            name: '',
            contact_person: '',
            mobile: '',
            email: '',
            vat_number: '',
            payment_terms_days: '0',
            notes: '',
            is_active: true,
          },
    )
  }

  return (
    <AppLayout>
      <PageHeader
        title={t('suppliers.title')}
        actions={canWrite('supplier.write') && <Button onClick={() => open()}>{t('suppliers.new')}</Button>}
      />
      <PurchasingNav />
      {suppliers.isPending ? (
        <Spinner />
      ) : listed.length === 0 ? (
        <EmptyState>{t('suppliers.empty')}</EmptyState>
      ) : (
        <Table>
          <thead className="bg-slate-50">
            <tr>
              <Th>{t('common.name')}</Th>
              <Th>{t('common.mobile')}</Th>
              {can('purchase.write') && <Th end>{t('suppliers.purchased')}</Th>}
              {can('purchase.write') && <Th end>{t('suppliers.balance')}</Th>}
              <Th />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {listed.map((s) => {
              const b = balanceOf(s.id)
              return (
                <tr key={s.id}>
                  <Td>
                    <span className="font-medium">{s.name}</span>
                    {!s.is_active && <Badge>{t('common.inactive')}</Badge>}
                    {s.contact_person && <div className="text-xs text-slate-500">{s.contact_person}</div>}
                  </Td>
                  <Td>{s.mobile && <Code>{s.mobile}</Code>}</Td>
                  {can('purchase.write') && (
                    <Td end>
                      <MoneyText value={b?.purchased} />
                    </Td>
                  )}
                  {can('purchase.write') && (
                    <Td end>
                      <span className={b && Money.of(b.balance).compare(0) > 0 ? 'font-semibold' : ''}>
                        <MoneyText value={b?.balance} />
                      </span>
                    </Td>
                  )}
                  <Td end>
                    <div className="flex justify-end gap-1">
                      {can('purchase.write') && (
                        <Link
                          to={`/suppliers/${s.id}/statement`}
                          className="min-h-11 content-center rounded-lg px-3 text-sm font-semibold text-brand-700 hover:bg-brand-50"
                        >
                          {t('statement.title')}
                        </Link>
                      )}
                      {canWrite('purchase.post') && (
                        <Button variant="ghost" onClick={() => setPay(s)}>
                          {t('suppliers.recordPayment')}
                        </Button>
                      )}
                      {canWrite('supplier.write') && (
                        <Button variant="ghost" onClick={() => open(s)}>
                          {t('common.edit')}
                        </Button>
                      )}
                    </div>
                  </Td>
                </tr>
              )
            })}
          </tbody>
        </Table>
      )}

      <Modal open={edit !== null} title={edit?.id ? t('common.edit') : t('suppliers.new')} onClose={() => setEdit(null)}>
        {edit && (
          <form
            className="space-y-3"
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              if (!edit.name.trim()) return setError(t('errors.required'))
              save.mutate()
            }}
          >
            <TextField
              label={t('common.name')}
              value={edit.name}
              onChange={(e) => setEdit({ ...edit, name: e.target.value })}
              required
            />
            <TextField
              label={t('suppliers.contactPerson')}
              value={edit.contact_person ?? ''}
              onChange={(e) => setEdit({ ...edit, contact_person: e.target.value })}
              optional
            />
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField
                label={t('common.mobile')}
                type="tel"
                ltr
                value={edit.mobile ?? ''}
                onChange={(e) => setEdit({ ...edit, mobile: e.target.value })}
                optional
              />
              <TextField
                label={t('common.email')}
                type="email"
                ltr
                value={edit.email ?? ''}
                onChange={(e) => setEdit({ ...edit, email: e.target.value })}
                optional
              />
              <TextField
                label={t('suppliers.vatNumber')}
                ltr
                value={edit.vat_number ?? ''}
                onChange={(e) => setEdit({ ...edit, vat_number: e.target.value })}
                optional
              />
              <TextField
                label={t('suppliers.paymentTerms')}
                inputMode="numeric"
                ltr
                value={edit.payment_terms_days}
                onChange={(e) => setEdit({ ...edit, payment_terms_days: e.target.value.replace(/\D/g, '').slice(0, 3) })}
              />
            </div>
            <TextArea
              label={t('common.notes')}
              value={edit.notes ?? ''}
              onChange={(e) => setEdit({ ...edit, notes: e.target.value })}
              optional
            />
            <Checkbox
              label={t('common.active')}
              checked={edit.is_active}
              onChange={(e) => setEdit({ ...edit, is_active: e.target.checked })}
            />
            {error && <Alert>{error}</Alert>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setEdit(null)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" loading={save.isPending}>
                {t('common.save')}
              </Button>
            </div>
          </form>
        )}
      </Modal>
      {pay && (
        <PaymentModal
          supplier={pay}
          onClose={() => setPay(null)}
          onRecorded={(id) => {
            setPay(null)
            setVoucher(id)
          }}
        />
      )}
      {voucher && <PaymentVoucherModal paymentId={voucher} justRecorded onClose={() => setVoucher(null)} />}
    </AppLayout>
  )
}

function PaymentModal({
  supplier,
  onClose,
  onRecorded,
}: {
  supplier: Supplier
  onClose: () => void
  onRecorded: (paymentId: string) => void
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId } = useBusiness()
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState<'cash' | 'card' | 'bank_transfer' | 'cheque'>('bank_transfer')
  const [reference, setReference] = useState('')
  const [paidAt, setPaidAt] = useState(today())
  const [key] = useState(() => crypto.randomUUID())
  const [error, setError] = useState('')
  const record = useMutation({
    mutationFn: () =>
      purchasingService.recordPayment({
        business_id: businessId,
        supplier_id: supplier.id,
        amount: parseDecimal(amount, 3)!,
        method,
        reference,
        paid_at: paidAt,
        idempotency_key: key,
      }),
    onSuccess: async (id) => {
      await qc.invalidateQueries({ queryKey: ['supplier-balances', businessId] })
      await qc.invalidateQueries({ queryKey: ['supplier-statement', businessId] })
      onRecorded(id)
    },
    onError: (e) => setError(errorText(e)),
  })
  return (
    <Modal open title={`${t('suppliers.recordPayment')} · ${supplier.name}`} onClose={onClose}>
      <form
        className="space-y-3"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          const v = parseDecimal(amount, 3)
          if (v === null || Money.of(v).isZero()) return setError(t('errors.invalid_number'))
          record.mutate()
        }}
      >
        <TextField
          label={t('suppliers.amount')}
          inputMode="decimal"
          ltr
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          required
        />
        <SelectField label={t('suppliers.method')} value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
          {(['cash', 'card', 'bank_transfer', 'cheque'] as const).map((m) => (
            <option key={m} value={m}>
              {t(`suppliers.methods.${m}`)}
            </option>
          ))}
        </SelectField>
        <TextField
          label={t('suppliers.reference')}
          ltr
          value={reference}
          onChange={(e) => setReference(e.target.value)}
          optional
        />
        <TextField label={t('common.date')} type="date" value={paidAt} onChange={(e) => setPaidAt(e.target.value)} />
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" loading={record.isPending}>
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------
export function PurchasesPage() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { businessId, canWrite } = useBusiness()
  const suppliers = useSuppliers(businessId)
  const [status, setStatus] = useState<PurchaseStatus | ''>('')
  const userId = useAuth().session?.user.id ?? ''
  const query = useQuery({
    queryKey: ['purchases', businessId, status, 'copy'],
    queryFn: () =>
      orOfflineCopy(
        () => purchasingService.purchases(businessId, status || undefined),
        () => cachedHeaders('purchase', businessId, userId, status || undefined),
      ),
    networkMode: 'always',
  })
  const list = { ...query, data: query.data?.data }
  const supplierName = (id: string) => suppliers.data?.find((s) => s.id === id)?.name ?? ''

  return (
    <AppLayout>
      <PageHeader
        title={t('purchasing.title')}
        actions={
          canWrite('purchase.receive') && (
            <Button onClick={() => navigate('/purchases/new')}>{t('purchasing.newPurchase')}</Button>
          )
        }
      />
      <PurchasingNav />
      <div className="mb-4 max-w-xs">
        <SelectField label={t('common.status')} value={status} onChange={(e) => setStatus(e.target.value as PurchaseStatus | '')}>
          <option value="">{t('common.all')}</option>
          {(['draft', 'posted', 'cancelled'] as const).map((s) => (
            <option key={s} value={s}>
              {t(`purchasing.status.${s}`)}
            </option>
          ))}
        </SelectField>
      </div>
      {query.data?.offline && (
        <div className="mb-3">
          <Alert tone="info">{t('offlineDocs.list')}</Alert>
        </div>
      )}
      {list.isPending ? (
        <Spinner />
      ) : list.data?.length === 0 ? (
        <EmptyState>{t('purchasing.emptyPurchases')}</EmptyState>
      ) : (
        <Table>
          <thead className="bg-slate-50">
            <tr>
              <Th>{t('purchasing.number')}</Th>
              <Th>{t('common.date')}</Th>
              <Th>{t('purchasing.supplier')}</Th>
              <Th>{t('purchasing.supplierInvoiceNo')}</Th>
              <Th end>{t('common.total')}</Th>
              <Th>{t('common.status')}</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {list.data?.map((p) => (
              <tr key={p.id} className="hover:bg-slate-50">
                <Td>
                  <Link to={`/purchases/${p.id}`} className="font-medium text-brand-800 hover:underline">
                    {p.number ? <Code>{p.number}</Code> : t('purchasing.status.draft')}
                  </Link>
                </Td>
                <Td>{formatDate(p.invoice_date, i18n.language as Language)}</Td>
                <Td>{supplierName(p.supplier_id)}</Td>
                <Td>{p.supplier_invoice_no && <Code>{p.supplier_invoice_no}</Code>}</Td>
                <Td end>
                  <MoneyText value={p.grand_total} />
                </Td>
                <Td>
                  <Badge tone={statusTone[p.status]}>{t(`purchasing.status.${p.status}`)}</Badge>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </AppLayout>
  )
}

export function PurchaseOrdersPage() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { businessId, canWrite } = useBusiness()
  const suppliers = useSuppliers(businessId)
  const list = useQuery({
    queryKey: ['purchase-orders', businessId],
    queryFn: () => purchasingService.purchaseOrders(businessId),
  })
  const supplierName = (id: string) => suppliers.data?.find((s) => s.id === id)?.name ?? ''

  return (
    <AppLayout>
      <PageHeader
        title={t('purchasing.orders')}
        actions={
          canWrite('purchase.write') && (
            <Button onClick={() => navigate('/purchases/orders/new')}>{t('purchasing.newOrder')}</Button>
          )
        }
      />
      <PurchasingNav />
      {list.isPending ? (
        <Spinner />
      ) : list.data?.length === 0 ? (
        <EmptyState>{t('purchasing.emptyOrders')}</EmptyState>
      ) : (
        <Table>
          <thead className="bg-slate-50">
            <tr>
              <Th>{t('purchasing.number')}</Th>
              <Th>{t('purchasing.orderDate')}</Th>
              <Th>{t('purchasing.supplier')}</Th>
              <Th end>{t('common.total')}</Th>
              <Th>{t('common.status')}</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {list.data?.map((p) => (
              <tr key={p.id} className="hover:bg-slate-50">
                <Td>
                  <Link to={`/purchases/orders/${p.id}`} className="font-medium text-brand-800 hover:underline">
                    {p.number ? <Code>{p.number}</Code> : t('purchasing.status.draft')}
                  </Link>
                </Td>
                <Td>{formatDate(p.order_date, i18n.language as Language)}</Td>
                <Td>{supplierName(p.supplier_id)}</Td>
                <Td end>
                  <MoneyText value={p.grand_total} />
                </Td>
                <Td>
                  <Badge tone={statusTone[p.status]}>{t(`purchasing.status.${p.status}`)}</Badge>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </AppLayout>
  )
}

// ---------------------------------------------------------------------------
// Shared line editor
// ---------------------------------------------------------------------------
interface EditLine {
  key: string
  po_item_id?: string | null
  product_id: string
  variant_id: string | null
  label: string
  sku: string
  quantity: string
  unit_cost: string
  tax_code: string
  qty_ordered?: string
  qty_received?: string
}

function useLineLabels(lines: (PurchaseLine | PoLine)[] | undefined) {
  const name = useLocalName()
  const { businessId } = useBusiness()
  const names = useQuery({
    queryKey: ['item-names', lines?.map((l) => `${l.product_id}:${l.variant_id ?? ''}`).join(',')],
    queryFn: async () =>
      (
        await orOfflineCopy(
          () =>
            catalogService.itemNames(
              [...new Set(lines!.map((l) => l.product_id))],
              lines!.flatMap((l) => (l.variant_id ? [l.variant_id] : [])),
            ),
          async () => {
            const names = await cachedNames(businessId, lines!)
            return new Map(
              lines!.flatMap((l, i) => {
                const n = names[i]
                return n ? [[`${l.product_id}:${l.variant_id ?? ''}`, n] as const] : []
              }),
            )
          },
        )
      ).data,
    enabled: Boolean(lines && lines.length),
    networkMode: 'always',
  })
  return {
    ready: !lines || lines.length === 0 || names.isSuccess,
    label: (l: { product_id: string; variant_id: string | null }) => {
      const n = names.data?.get(`${l.product_id}:${l.variant_id ?? ''}`)
      return { label: n ? name(n.name_en, n.name_ar) : '…', sku: n?.sku ?? '' }
    },
  }
}

function LinesEditor({
  lines,
  setLines,
  editable,
  showReceived,
}: {
  lines: EditLine[]
  setLines: (fn: (l: EditLine[]) => EditLine[]) => void
  editable: boolean
  showReceived?: boolean
}) {
  const { t } = useTranslation()
  const name = useLocalName()
  const { businessId } = useBusiness()
  const taxes = useTaxes(businessId)
  const rate = (code: string) => taxes.data?.find((x) => x.code === code)?.rate ?? '0'
  const totals = sumLines(lines.map((l) => ({ quantity: l.quantity, unit_cost: l.unit_cost, rate: rate(l.tax_code) })))
  const update = (key: string, patch: Partial<EditLine>) =>
    setLines((ls) => ls.map((x) => (x.key === key ? { ...x, ...patch } : x)))
  const input = 'min-h-11 w-24 rounded-lg border border-slate-300 px-2 text-end disabled:bg-slate-50'

  return (
    <Card className="space-y-3">
      {editable && (
        <ProductPicker
          businessId={businessId}
          onPick={(p) =>
            setLines((ls) => [
              ...ls,
              {
                key: crypto.randomUUID(),
                product_id: p.product_id,
                variant_id: p.variant_id,
                label: p.label,
                sku: p.sku,
                quantity: '1',
                unit_cost: p.purchase_price ? Money.of(p.purchase_price, 4).toString() : '',
                tax_code: p.tax_code,
              },
            ])
          }
        />
      )}
      <p className="text-xs text-slate-500">{t('purchasing.costsExclusive')}</p>
      {lines.length === 0 ? (
        <EmptyState>{t('purchasing.addItemsHint')}</EmptyState>
      ) : (
        <Table>
          <thead className="bg-slate-50">
            <tr>
              <Th>{t('common.item')}</Th>
              {showReceived && <Th end>{t('purchasing.received')}</Th>}
              <Th end>{t('common.quantity')}</Th>
              <Th end>{t('stock.unitCost')}</Th>
              <Th>{t('products.taxCode')}</Th>
              <Th end>{t('common.total')}</Th>
              {editable && <Th />}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {lines.map((l) => {
              const ok = parseDecimal(l.quantity, 3) !== null && parseDecimal(l.unit_cost, 4) !== null
              const a = ok ? lineAmounts(l.quantity, l.unit_cost, rate(l.tax_code)) : null
              return (
                <tr key={l.key}>
                  <Td>
                    <div>{l.label}</div>
                    <Code>{l.sku}</Code>
                  </Td>
                  {showReceived && (
                    <Td end>
                      <QtyText value={l.qty_received ?? '0'} /> / <QtyText value={l.qty_ordered ?? l.quantity} />
                    </Td>
                  )}
                  <Td end>
                    <input
                      aria-label={t('common.quantity')}
                      inputMode="decimal"
                      dir="ltr"
                      disabled={!editable}
                      className={input}
                      value={l.quantity}
                      onChange={(e) => update(l.key, { quantity: e.target.value })}
                    />
                  </Td>
                  <Td end>
                    <input
                      aria-label={t('stock.unitCost')}
                      inputMode="decimal"
                      dir="ltr"
                      disabled={!editable}
                      className={input}
                      value={l.unit_cost}
                      onChange={(e) => update(l.key, { unit_cost: e.target.value })}
                    />
                  </Td>
                  <Td>
                    <select
                      aria-label={t('products.taxCode')}
                      disabled={!editable}
                      className="min-h-11 rounded-lg border border-slate-300 px-2 disabled:bg-slate-50"
                      value={l.tax_code}
                      onChange={(e) => update(l.key, { tax_code: e.target.value })}
                    >
                      {taxes.data?.map((x) => (
                        <option key={x.code} value={x.code}>
                          {name(x.name_en, x.name_ar)}
                        </option>
                      ))}
                    </select>
                  </Td>
                  <Td end>{a ? <MoneyText value={a.total.toString()} /> : <span className="text-red-600">!</span>}</Td>
                  {editable && (
                    <Td end>
                      <Button type="button" variant="ghost" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>
                        {t('common.remove')}
                      </Button>
                    </Td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </Table>
      )}
      <dl className="ms-auto grid max-w-xs grid-cols-2 gap-1 text-sm">
        <dt className="text-slate-600">{t('common.subtotal')}</dt>
        <dd className="text-end">
          <MoneyText value={totals.subtotal.toString()} />
        </dd>
        <dt className="text-slate-600">{t('common.vat')}</dt>
        <dd className="text-end">
          <MoneyText value={totals.vat.toString()} />
        </dd>
        <dt className="font-semibold">{t('common.total')}</dt>
        <dd className="text-end font-semibold">
          <MoneyText value={totals.total.toString()} />
        </dd>
      </dl>
    </Card>
  )
}

const linesValid = (lines: EditLine[]) =>
  lines.length > 0 &&
  lines.every((l) => {
    const q = parseDecimal(l.quantity, 3)
    return q !== null && !Money.of(q).isZero() && parseDecimal(l.unit_cost, 4) !== null
  })

const toWire = (lines: EditLine[]): PurchaseLine[] =>
  lines.map((l) => ({
    po_item_id: l.po_item_id ?? null,
    product_id: l.product_id,
    variant_id: l.variant_id,
    quantity: parseDecimal(l.quantity, 3)!,
    unit_cost: parseDecimal(l.unit_cost, 4)!,
    tax_code: l.tax_code,
  }))

function HeaderFields({
  supplierId,
  setSupplierId,
  branchId,
  setBranchId,
  editable,
  children,
}: {
  supplierId: string
  setSupplierId: (v: string) => void
  branchId: string
  setBranchId: (v: string) => void
  editable: boolean
  children?: ReactNode
}) {
  const { t } = useTranslation()
  const name = useLocalName()
  const { businessId } = useBusiness()
  const suppliers = useSuppliers(businessId)
  const branches = useBranches(businessId)
  return (
    <Card>
      <fieldset disabled={!editable} className="grid gap-4 sm:grid-cols-3">
        <SelectField label={t('purchasing.supplier')} value={supplierId} onChange={(e) => setSupplierId(e.target.value)} required>
          <option value="">{t('purchasing.chooseSupplier')}</option>
          {suppliers.data
            ?.filter((s) => !s.is_system && (s.is_active || s.id === supplierId))
            .map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
        </SelectField>
        <SelectField label={t('common.branch')} value={branchId} onChange={(e) => setBranchId(e.target.value)}>
          {branches.data?.map((b) => (
            <option key={b.id} value={b.id}>
              {name(b.name_en, b.name_ar)}
            </option>
          ))}
        </SelectField>
        {children}
      </fieldset>
      {suppliers.data?.length === 0 && (
        <p className="mt-3 text-sm">
          <Link to="/suppliers" className="font-semibold text-brand-700 hover:underline">
            {t('purchasing.addSupplierFirst')}
          </Link>
        </p>
      )}
    </Card>
  )
}

// ---------------------------------------------------------------------------
// Purchase editor (draft → posted)
// ---------------------------------------------------------------------------
export function PurchaseEditorPage() {
  const { id } = useParams()
  const { t } = useTranslation()
  const userId = useAuth().session?.user.id ?? ''
  const docQuery = useQuery({
    queryKey: ['purchase', id, 'copy'],
    queryFn: () =>
      orOfflineCopy(
        () => purchasingService.purchase(id!),
        () => cachedPurchase(userId, id!),
      ),
    enabled: Boolean(id),
    networkMode: 'always',
  })
  const doc = { ...docQuery, data: docQuery.data?.data }
  const offline = docQuery.data?.offline === true
  const labels = useLineLabels(doc.data?.lines)
  const { businessId } = useBusiness()
  const branches = useBranches(businessId)
  const errorText = useErrorText()
  if ((id && (doc.isPending || !labels.ready)) || branches.isPending) return <Spinner />
  if (doc.isError)
    return (
      <AppLayout>
        <Alert>{navigator.onLine ? errorText(doc.error) : t('offlineDocs.missing')}</Alert>
      </AppLayout>
    )
  const initialLines: EditLine[] = (doc.data?.lines ?? []).map((l) => ({
    key: l.id ?? crypto.randomUUID(),
    po_item_id: l.po_item_id,
    product_id: l.product_id,
    variant_id: l.variant_id,
    quantity: l.quantity,
    unit_cost: l.unit_cost,
    tax_code: l.tax_code,
    ...labels.label(l),
  }))
  return (
    <PurchaseEditor
      key={`${id ?? 'new'}-${doc.data?.header.version ?? 0}-${doc.data?.header.status ?? ''}`}
      header={doc.data?.header ?? null}
      rawLines={doc.data?.lines ?? []}
      initialLines={initialLines}
      defaultBranch={branches.data?.[0]?.id ?? ''}
      offline={offline}
    />
  )
}

function PurchaseEditor({
  header,
  rawLines,
  initialLines,
  defaultBranch,
  offline = false,
}: {
  header: Awaited<ReturnType<typeof purchasingService.purchase>>['header'] | null
  rawLines: PurchaseLine[]
  initialLines: EditLine[]
  defaultBranch: string
  /** Shown from this device's offline copy: view only. */
  offline?: boolean
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId, canWrite: canWriteLive } = useBusiness()
  // The offline copy is view only: nothing can be saved, posted or returned.
  const canWrite = (p: string) => !offline && canWriteLive(p)
  const [supplierId, setSupplierId] = useState(header?.supplier_id ?? '')
  const [branchId, setBranchId] = useState(header?.branch_id ?? defaultBranch)
  const [invoiceNo, setInvoiceNo] = useState(header?.supplier_invoice_no ?? '')
  const [invoiceDate, setInvoiceDate] = useState(header?.invoice_date ?? today())
  const [notes, setNotes] = useState(header?.notes ?? '')
  const [lines, setLines] = useState<EditLine[]>(initialLines)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [returnOpen, setReturnOpen] = useState(false)
  const status = header?.status ?? 'draft'
  const editable = status === 'draft' && canWrite('purchase.receive')

  const refresh = async (id: string) => {
    await qc.invalidateQueries({ queryKey: ['purchases', businessId] })
    await qc.invalidateQueries({ queryKey: ['purchase', id] })
    await refreshStock(qc, businessId)
  }

  const saveDraft = async () => {
    const id = await purchasingService.savePurchase({
      business_id: businessId,
      id: header?.id,
      version: header?.version,
      branch_id: branchId,
      supplier_id: supplierId,
      po_id: header?.po_id ?? null,
      supplier_invoice_no: invoiceNo,
      invoice_date: invoiceDate,
      notes,
      lines: toWire(lines),
    })
    return id
  }

  const save = useMutation({
    mutationFn: saveDraft,
    onSuccess: async (id) => {
      await refresh(id)
      setInfo(t('common.saved'))
      if (!header) navigate(`/purchases/${id}`, { replace: true })
    },
    onError: (e) => setError(errorText(e)),
  })

  const post = useMutation({
    mutationFn: async () => {
      const id = await saveDraft()
      const number = await purchasingService.postPurchase(id)
      return { id, number }
    },
    onSuccess: async ({ id }) => {
      await refresh(id)
      await qc.invalidateQueries({ queryKey: ['purchase-orders', businessId] })
      await refreshStock(qc, businessId)
      if (!header) navigate(`/purchases/${id}`, { replace: true })
    },
    onError: (e) => setError(errorText(e)),
  })

  const cancel = useMutation({
    mutationFn: () => purchasingService.cancelPurchase(header!.id),
    onSuccess: () => refresh(header!.id),
    onError: (e) => setError(errorText(e)),
  })

  const check = () => {
    setError('')
    setInfo('')
    const problem = !supplierId ? t('purchasing.chooseSupplier') : !linesValid(lines) ? t('errors.invalid_lines') : ''
    setError(problem)
    return !problem
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (check()) save.mutate()
  }

  return (
    <AppLayout>
      <PageHeader
        title={header?.number ? `${t('purchasing.purchase')} ${header.number}` : t('purchasing.newPurchase')}
        actions={<Badge tone={statusTone[status]}>{t(`purchasing.status.${status}`)}</Badge>}
      />
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <HeaderFields
          supplierId={supplierId}
          setSupplierId={setSupplierId}
          branchId={branchId}
          setBranchId={setBranchId}
          editable={editable}
        >
          <TextField
            label={t('purchasing.supplierInvoiceNo')}
            ltr
            value={invoiceNo}
            onChange={(e) => setInvoiceNo(e.target.value)}
            optional
          />
          <TextField
            label={t('purchasing.invoiceDate')}
            type="date"
            value={invoiceDate}
            onChange={(e) => setInvoiceDate(e.target.value)}
          />
          <TextField label={t('common.notes')} value={notes} onChange={(e) => setNotes(e.target.value)} optional />
        </HeaderFields>
        {header?.po_id && (
          <p className="text-sm">
            <Link to={`/purchases/orders/${header.po_id}`} className="font-semibold text-brand-700 hover:underline">
              {t('purchasing.fromOrder')}
            </Link>
          </p>
        )}
        <LinesEditor lines={lines} setLines={setLines} editable={editable} />
        {error && <Alert>{error}</Alert>}
        {info && <Alert tone="success">{info}</Alert>}
        {offline && <Alert tone="info">{t('offlineDocs.detail')}</Alert>}
        {status === 'posted' && <Alert tone="success">{t('purchasing.postedInfo', { number: header?.number })}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => navigate('/purchases')}>
            {t('common.back')}
          </Button>
          {status === 'draft' && header && canWrite('purchase.receive') && (
            <Button
              type="button"
              variant="danger"
              loading={cancel.isPending}
              onClick={() => confirm(t('purchasing.cancelConfirm')) && cancel.mutate()}
            >
              {t('purchasing.cancelDraft')}
            </Button>
          )}
          {editable && (
            <Button type="submit" variant="secondary" loading={save.isPending}>
              {t('purchasing.saveDraft')}
            </Button>
          )}
          {editable && canWrite('purchase.post') && (
            <Button
              type="button"
              loading={post.isPending}
              onClick={() => check() && confirm(t('purchasing.postConfirm')) && post.mutate()}
            >
              {t('purchasing.post')}
            </Button>
          )}
          {status === 'posted' && canWrite('purchase.post') && (
            <Button type="button" variant="secondary" onClick={() => setReturnOpen(true)}>
              {t('purchasing.return')}
            </Button>
          )}
        </div>
      </form>
      {!offline && (
        <div className="mt-4">
          <PurchaseAttachments purchaseId={header?.id ?? null} status={status} />
        </div>
      )}
      {returnOpen && header && (
        <ReturnModal header={header} rawLines={rawLines} labels={initialLines} onClose={() => setReturnOpen(false)} />
      )}
    </AppLayout>
  )
}

function ReturnModal({
  header,
  rawLines,
  labels,
  onClose,
}: {
  header: NonNullable<Parameters<typeof PurchaseEditor>[0]['header']>
  rawLines: PurchaseLine[]
  labels: EditLine[]
  onClose: () => void
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId } = useBusiness()
  const returned = useQuery({ queryKey: ['returned', header.id], queryFn: () => purchasingService.returnedQuantities(header.id) })
  const [qty, setQty] = useState<Record<string, string>>({})
  const [reason, setReason] = useState('')
  const [key] = useState(() => crypto.randomUUID())
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)

  const post = useMutation({
    mutationFn: () =>
      purchasingService.postReturn({
        business_id: businessId,
        branch_id: header.branch_id,
        supplier_id: header.supplier_id,
        purchase_id: header.id,
        reason,
        idempotency_key: key,
        lines: Object.entries(qty)
          .filter(([, v]) => v.trim() !== '')
          .map(([id, v]) => ({ purchase_item_id: id, quantity: parseDecimal(v, 3)! })),
      }),
    onSuccess: async () => {
      setDone(true)
      await qc.invalidateQueries({ queryKey: ['returned', header.id] })
      await refreshStock(qc, businessId)
      await qc.invalidateQueries({ queryKey: ['supplier-balances', businessId] })
    },
    onError: (e) => setError(errorText(e)),
  })

  const remaining = (l: PurchaseLine) => Money.of(l.quantity).minus(returned.data?.[l.id!] ?? '0')

  return (
    <Modal open title={t('purchasing.returnTitle')} onClose={onClose}>
      {returned.isPending ? (
        <Spinner />
      ) : done ? (
        <>
          <Alert tone="success">{t('purchasing.returnPosted')}</Alert>
          <div className="flex justify-end">
            <Button onClick={onClose}>{t('common.close')}</Button>
          </div>
        </>
      ) : (
        <form
          className="space-y-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            setError('')
            const entries = Object.entries(qty).filter(([, v]) => v.trim() !== '')
            if (entries.length === 0) return setError(t('errors.lines_required'))
            for (const [id, v] of entries) {
              const p = parseDecimal(v, 3)
              const line = rawLines.find((l) => l.id === id)!
              if (p === null || Money.of(p).isZero() || Money.of(p).compare(remaining(line)) > 0)
                return setError(t('errors.over_return'))
            }
            post.mutate()
          }}
        >
          <ul className="space-y-2">
            {rawLines.map((l) => {
              const lab = labels.find((x) => x.key === l.id)
              const rem = remaining(l)
              return (
                <li key={l.id} className="flex items-center justify-between gap-3">
                  <span className="text-sm">
                    {lab?.label}
                    <span className="block text-xs text-slate-500">
                      {t('purchasing.returnable')}: <QtyText value={rem.toString()} />
                    </span>
                  </span>
                  <input
                    aria-label={t('purchasing.returnQty')}
                    inputMode="decimal"
                    dir="ltr"
                    disabled={rem.isZero() || rem.isNegative()}
                    className="min-h-11 w-24 rounded-lg border border-slate-300 px-2 text-end disabled:bg-slate-50"
                    value={qty[l.id!] ?? ''}
                    onChange={(e) => setQty((q) => ({ ...q, [l.id!]: e.target.value }))}
                  />
                </li>
              )
            })}
          </ul>
          <TextField label={t('common.reason')} value={reason} onChange={(e) => setReason(e.target.value)} optional />
          {error && <Alert>{error}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" loading={post.isPending}>
              {t('purchasing.postReturn')}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  )
}

// ---------------------------------------------------------------------------
// Purchase order editor (draft → ordered → received via purchases)
// ---------------------------------------------------------------------------
export function PurchaseOrderEditorPage() {
  const { id } = useParams()
  const doc = useQuery({
    queryKey: ['purchase-order', id],
    queryFn: () => purchasingService.purchaseOrder(id!),
    enabled: Boolean(id),
  })
  const labels = useLineLabels(doc.data?.lines)
  const { businessId } = useBusiness()
  const branches = useBranches(businessId)
  const errorText = useErrorText()
  if ((id && (doc.isPending || !labels.ready)) || branches.isPending) return <Spinner />
  if (doc.isError)
    return (
      <AppLayout>
        <Alert>{errorText(doc.error)}</Alert>
      </AppLayout>
    )
  const initialLines: EditLine[] = (doc.data?.lines ?? []).map((l) => ({
    key: l.id ?? crypto.randomUUID(),
    product_id: l.product_id,
    variant_id: l.variant_id,
    quantity: l.quantity,
    unit_cost: l.unit_cost,
    tax_code: l.tax_code,
    qty_ordered: l.quantity,
    qty_received: l.qty_received,
    ...labels.label(l),
  }))
  return (
    <PurchaseOrderEditor
      key={`${id ?? 'new'}-${doc.data?.header.version ?? 0}-${doc.data?.header.status ?? ''}`}
      header={doc.data?.header ?? null}
      initialLines={initialLines}
      defaultBranch={branches.data?.[0]?.id ?? ''}
    />
  )
}

function PurchaseOrderEditor({
  header,
  initialLines,
  defaultBranch,
}: {
  header: Awaited<ReturnType<typeof purchasingService.purchaseOrder>>['header'] | null
  initialLines: EditLine[]
  defaultBranch: string
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId, canWrite } = useBusiness()
  const [supplierId, setSupplierId] = useState(header?.supplier_id ?? '')
  const [branchId, setBranchId] = useState(header?.branch_id ?? defaultBranch)
  const [orderDate, setOrderDate] = useState(header?.order_date ?? today())
  const [expected, setExpected] = useState(header?.expected_date ?? '')
  const [notes, setNotes] = useState(header?.notes ?? '')
  const [lines, setLines] = useState<EditLine[]>(initialLines)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const status = header?.status ?? 'draft'
  const editable = status === 'draft' && canWrite('purchase.write')

  const refresh = async (id: string) => {
    await qc.invalidateQueries({ queryKey: ['purchase-orders', businessId] })
    await qc.invalidateQueries({ queryKey: ['purchase-order', id] })
  }
  const saveDraft = () =>
    purchasingService.savePurchaseOrder({
      business_id: businessId,
      id: header?.id,
      version: header?.version,
      branch_id: branchId,
      supplier_id: supplierId,
      order_date: orderDate,
      expected_date: expected || null,
      notes,
      lines: toWire(lines),
    })

  const save = useMutation({
    mutationFn: saveDraft,
    onSuccess: async (id) => {
      await refresh(id)
      setInfo(t('common.saved'))
      if (!header) navigate(`/purchases/orders/${id}`, { replace: true })
    },
    onError: (e) => setError(errorText(e)),
  })
  const order = useMutation({
    mutationFn: async () => {
      const id = await saveDraft()
      await purchasingService.setPurchaseOrderStatus(id, 'ordered')
      return id
    },
    onSuccess: async (id) => {
      await refresh(id)
      if (!header) navigate(`/purchases/orders/${id}`, { replace: true })
    },
    onError: (e) => setError(errorText(e)),
  })
  const cancel = useMutation({
    mutationFn: () => purchasingService.setPurchaseOrderStatus(header!.id, 'cancelled'),
    onSuccess: () => refresh(header!.id),
    onError: (e) => setError(errorText(e)),
  })
  const receive = useMutation({
    mutationFn: () => purchasingService.receivePurchaseOrder(header!.id),
    onSuccess: (purchaseId) => navigate(`/purchases/${purchaseId}`),
    onError: (e) => setError(errorText(e)),
  })

  const check = () => {
    setError('')
    setInfo('')
    const problem = !supplierId ? t('purchasing.chooseSupplier') : !linesValid(lines) ? t('errors.invalid_lines') : ''
    setError(problem)
    return !problem
  }

  return (
    <AppLayout>
      <PageHeader
        title={header?.number ? `${t('purchasing.order')} ${header.number}` : t('purchasing.newOrder')}
        actions={<Badge tone={statusTone[status]}>{t(`purchasing.status.${status}`)}</Badge>}
      />
      <form
        className="space-y-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          if (check()) save.mutate()
        }}
      >
        <HeaderFields
          supplierId={supplierId}
          setSupplierId={setSupplierId}
          branchId={branchId}
          setBranchId={setBranchId}
          editable={editable}
        >
          <TextField
            label={t('purchasing.orderDate')}
            type="date"
            value={orderDate}
            onChange={(e) => setOrderDate(e.target.value)}
          />
          <TextField
            label={t('purchasing.expectedDate')}
            type="date"
            value={expected}
            onChange={(e) => setExpected(e.target.value)}
            optional
          />
          <TextField label={t('common.notes')} value={notes} onChange={(e) => setNotes(e.target.value)} optional />
        </HeaderFields>
        <LinesEditor lines={lines} setLines={setLines} editable={editable} showReceived={status !== 'draft'} />
        {error && <Alert>{error}</Alert>}
        {info && <Alert tone="success">{info}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => navigate('/purchases/orders')}>
            {t('common.back')}
          </Button>
          {header && (status === 'draft' || status === 'ordered') && canWrite('purchase.write') && (
            <Button
              type="button"
              variant="danger"
              loading={cancel.isPending}
              onClick={() => confirm(t('purchasing.cancelConfirm')) && cancel.mutate()}
            >
              {t('purchasing.cancelOrder')}
            </Button>
          )}
          {editable && (
            <Button type="submit" variant="secondary" loading={save.isPending}>
              {t('purchasing.saveDraft')}
            </Button>
          )}
          {editable && (
            <Button type="button" loading={order.isPending} onClick={() => check() && order.mutate()}>
              {t('purchasing.markOrdered')}
            </Button>
          )}
          {(status === 'ordered' || status === 'partially_received') && canWrite('purchase.receive') && (
            <Button type="button" loading={receive.isPending} onClick={() => receive.mutate()}>
              {t('purchasing.receive')}
            </Button>
          )}
        </div>
      </form>
    </AppLayout>
  )
}
