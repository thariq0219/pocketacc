import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { refreshStock, useBranches, useBusiness, useBusinessProfile, useLocalName, useTaxes, useUnits } from '../app/business'
import { useAuth } from '../app/AuthProvider'
import { AppLayout } from '../app/layouts'
import { CartLines } from '../components/CartLines'
import { DiscountField } from '../components/DiscountField'
import { CustomLineModal } from '../components/CustomLineModal'
import { CustomerPicker } from '../components/CustomerPicker'
import { useDebounced, useErrorText } from '../components/hooks'
import { OpenPriceModal } from '../components/OpenPriceModal'
import { ProductPicker } from '../components/ProductPicker'
import { ReturnModal } from '../components/ReturnModal'
import { DocumentPrint, SalePrint } from '../components/SalePrint'
import { SalesNav } from '../components/SalesNav'
import type { Tone } from '../components/status'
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
  Spinner,
  Table,
  Td,
  TextArea,
  TextField,
  Th,
} from '../components/ui'
import { AppError } from '../data/api/errors'
import {
  salesService,
  type Customer,
  type PaymentStatus,
  type ProformaHeader,
  type ProformaItem,
  type ProformaStatus,
} from '../data/api/sales'
import {
  addItem,
  invoiceDiscountAmount,
  setInvoiceDiscountPct,
  cartTotals,
  emptyCart,
  needsDiscountPermission,
  addCustomLine,
  proformaLine,
  toCartItem,
  toSaleLines,
  type Cart,
  type CartItemSource,
} from '../domain/cart'
import { Money } from '../domain/money'
import { arabicDocs, branchLabel, buildProformaReceipt, receiptDate } from '../domain/receipt'
import { normalizeMobile } from '../domain/validation'
import { formatDate } from '../i18n/format'
import {
  cachedHeaders,
  cachedProforma,
  cachedSale,
  cachedSales,
  orOfflineCopy,
  recentSalesInfo,
} from '../lib/offline/recentSales'
import type { Language } from '../i18n'

/** Today in Muscat as YYYY-MM-DD (business dates are local). */
const todayLocal = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Muscat' }).format(new Date())

const payTone: Record<PaymentStatus, Tone> = { paid: 'green', partial: 'amber', unpaid: 'red', refunded: 'slate' }
const proformaTone: Record<ProformaStatus, Tone> = {
  draft: 'slate',
  sent: 'sky',
  accepted: 'green',
  converted: 'green',
  cancelled: 'red',
}

// ---------------------------------------------------------------------------
// Sales history
// ---------------------------------------------------------------------------
export function SalesPage() {
  const { t } = useTranslation()
  const errorText = useErrorText()
  const { businessId, can } = useBusiness()
  const userId = useAuth().session?.user.id ?? ''
  const [from, setFrom] = useState(todayLocal)
  const [to, setTo] = useState(todayLocal)
  const [text, setText] = useState('')
  const query = useDebounced(text.trim())
  const sales = useQuery({
    queryKey: ['sales', businessId, from, to, query, 'copy'],
    // No connection: this device's copy of recent sales (lib/offline/recentSales.ts).
    queryFn: () =>
      orOfflineCopy(
        () => salesService.sales(businessId, { from, to, query }),
        async () =>
          (await recentSalesInfo(businessId, userId)) ? cachedSales(businessId, userId, { from, to, query }) : undefined,
      ),
    networkMode: 'always',
  })
  const copyInfo = useQuery({
    queryKey: ['recent-sales-info', businessId, userId],
    queryFn: async () => (await recentSalesInfo(businessId, userId)) ?? null,
    enabled: sales.data?.offline === true,
    networkMode: 'always',
  })
  const rows = sales.data?.data ?? []
  const showSummary = can('report.sales') || can('sale.view_all')
  const summary = useQuery({
    queryKey: ['sales', businessId, 'summary', from, to],
    queryFn: () => salesService.summary(businessId, from, to),
    enabled: showSummary && Boolean(from && to),
  })

  return (
    <AppLayout>
      <PageHeader title={t('sales.title')} />
      <SalesNav />
      <Card className="mb-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <TextField label={t('sales.from')} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <TextField label={t('sales.to')} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          <TextField label={t('sales.searchNumber')} value={text} onChange={(e) => setText(e.target.value)} ltr />
        </div>
      </Card>

      {showSummary && summary.data && (
        <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label={t('sales.invoices')} value={String(summary.data.invoices)} plain />
          <Stat label={t('sales.netSales')} value={summary.data.net_sales} />
          <Stat label={t('sales.vatTotal')} value={summary.data.vat_total} />
          <Stat label={t('sales.outstanding')} value={summary.data.outstanding} />
          {(['cash', 'card', 'bank_transfer'] as const)
            .filter((m) => summary.data.payments[m])
            .map((m) => (
              <Stat key={m} label={t(`sales.method.${m}`)} value={summary.data.payments[m]!} />
            ))}
          {summary.data.credit_notes > 0 && <Stat label={t('sales.returns')} value={summary.data.returns} />}
        </div>
      )}
      {summary.isError && <Alert>{errorText(summary.error)}</Alert>}

      {sales.isError && <Alert>{errorText(sales.error)}</Alert>}
      {sales.data?.offline && (
        <div className="mb-3">
          <Alert tone="info">
            {t('sales.offlineCopy', { time: copyInfo.data ? receiptDate(copyInfo.data.synced_at) : '—' })}
          </Alert>
        </div>
      )}
      {sales.isPending ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <EmptyState>{t('sales.empty')}</EmptyState>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>{t('sales.number')}</Th>
              <Th>{t('common.date')}</Th>
              <Th>{t('sales.type')}</Th>
              <Th>{t('sales.customer')}</Th>
              <Th end>{t('common.total')}</Th>
              <Th>{t('common.status')}</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((s) => (
              <tr key={s.id} className="hover:bg-slate-50">
                <Td>
                  <Link to={`/sales/${s.id}`} className="text-brand-700 hover:underline">
                    <Code>{s.invoice_number}</Code>
                  </Link>
                </Td>
                <Td>
                  <span dir="ltr" className="tabular-nums">
                    {receiptDate(s.created_at)}
                  </span>
                </Td>
                <Td>{t(`sales.docType.${s.doc_type}`)}</Td>
                <Td>{s.customer_snapshot?.name ?? '—'}</Td>
                <Td end>
                  <MoneyText value={s.grand_total} />
                </Td>
                <Td>
                  <div className="flex flex-wrap gap-1">
                    {s.doc_type === 'invoice' && (
                      <Badge tone={payTone[s.payment_status]}>{t(`sales.paymentStatus.${s.payment_status}`)}</Badge>
                    )}
                    {s.status === 'voided' && <Badge tone="red">{t('sales.status.voided')}</Badge>}
                  </div>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </AppLayout>
  )
}

function Stat({ label, value, plain }: { label: string; value: string; plain?: boolean }) {
  return (
    <div className="rounded-xl bg-white p-3 shadow-sm ring-1 ring-slate-200">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="mt-1 text-lg font-semibold">{plain ? value : <MoneyText value={value} />}</div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Sale detail: reprint and void
// ---------------------------------------------------------------------------
export function SaleDetailPage() {
  const { id = '' } = useParams()
  const { t } = useTranslation()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const name = useLocalName()
  const { businessId, canWrite } = useBusiness()
  const userId = useAuth().session?.user.id ?? ''
  const saleQuery = useQuery({
    // Own key: this query holds { data, offline }, SalePrint's ['sale', id] holds the sale itself.
    queryKey: ['sale', id, 'copy'],
    queryFn: () =>
      orOfflineCopy(
        () => salesService.sale(id),
        () => cachedSale(userId, id),
      ),
    networkMode: 'always',
  })
  const sale = { isError: saleQuery.isError, error: saleQuery.error, data: saleQuery.data?.data }
  // The offline copy is read-only: returns and voids need the server.
  const offlineCopy = saleQuery.data?.offline === true
  const [voiding, setVoiding] = useState(false)
  const [reason, setReason] = useState('')
  const [key] = useState(() => crypto.randomUUID())
  const [error, setError] = useState('')
  const [voided, setVoided] = useState<string | null>(null)
  const [returning, setReturning] = useState(false)
  const [returned, setReturned] = useState<{ number: string; total: string; refunded: string } | null>(null)

  const afterReturn = async () => {
    await qc.invalidateQueries({ queryKey: ['sale', id] })
    await qc.invalidateQueries({ queryKey: ['returnable', id] })
    await qc.invalidateQueries({ queryKey: ['sales', businessId] })
    await qc.invalidateQueries({ queryKey: ['cash-summary'] })
    await qc.invalidateQueries({ queryKey: ['customer-balances', businessId] })
    await refreshStock(qc, businessId)
  }

  const doVoid = useMutation({
    mutationFn: () => salesService.voidSale(id, reason.trim(), key),
    onSuccess: async (r) => {
      setVoiding(false)
      setVoided(r.invoice_number)
      await qc.invalidateQueries({ queryKey: ['sale', id] })
      await qc.invalidateQueries({ queryKey: ['sales', businessId] })
      await qc.invalidateQueries({ queryKey: ['cash-summary'] })
      await refreshStock(qc, businessId)
    },
    onError: (e) => setError(errorText(e)),
  })

  if (sale.isError)
    return (
      <AppLayout>
        <Alert>{navigator.onLine ? errorText(sale.error) : t('sales.notOffline')}</Alert>
      </AppLayout>
    )
  if (!sale.data) return <Spinner />
  const { header: h, items, payments, creditNote, original } = sale.data
  const returns = sale.data.returns ?? []
  const canVoid =
    !offlineCopy &&
    canWrite('sale.void') &&
    h.doc_type === 'invoice' &&
    h.status === 'finalized' &&
    h.business_date === todayLocal() &&
    returns.length === 0
  const canReturn = !offlineCopy && canWrite('sale.return') && h.doc_type === 'invoice' && h.status === 'finalized'
  // Credit from returns is applied to this invoice (balance_due of a return is negative).
  const credited = returns.reduce((s, r) => s.minus(r.balance_due), Money.zero())
  const settled = Money.of(sale.data.collected ?? '0').plus(credited)

  return (
    <AppLayout>
      <PageHeader
        title={`${t(`sales.docType.${h.doc_type}`)} ${h.invoice_number}`}
        actions={
          (canVoid || canReturn) && (
            <div className="flex flex-wrap gap-2">
              {canReturn && (
                <Button variant="secondary" onClick={() => setReturning(true)}>
                  {t('returns.action')}
                </Button>
              )}
              {canVoid && (
                <Button variant="danger" onClick={() => setVoiding(true)}>
                  {t('sales.void')}
                </Button>
              )}
            </div>
          )
        }
      >
        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
          <span dir="ltr">{receiptDate(h.created_at)}</span>
          {h.doc_type === 'invoice' && (
            <Badge tone={payTone[h.payment_status]}>{t(`sales.paymentStatus.${h.payment_status}`)}</Badge>
          )}
          {h.status === 'voided' && <Badge tone="red">{t('sales.status.voided')}</Badge>}
          {creditNote && (
            <Link to={`/sales/${creditNote.id}`} className="text-brand-700 hover:underline">
              {t('sales.creditNoteLink', { number: creditNote.invoice_number })}
            </Link>
          )}
          {returns.map((r) => (
            <Link key={r.id} to={`/sales/${r.id}`} className="text-brand-700 hover:underline">
              {t('returns.link', { number: r.invoice_number })}
            </Link>
          ))}
          {original && (
            <Link to={`/sales/${original.id}`} className="text-brand-700 hover:underline">
              {t('sales.originalLink', { number: original.invoice_number })}
            </Link>
          )}
        </div>
      </PageHeader>
      <SalesNav />
      {offlineCopy && (
        <div className="mb-4">
          <Alert tone="info">{t('sales.offlineDetail')}</Alert>
        </div>
      )}
      {voided && (
        <div className="mb-4">
          <Alert tone="success">{t('sales.voided', { number: voided })}</Alert>
        </div>
      )}
      {returned && (
        <div className="mb-4">
          <Alert tone="success">
            {t('returns.done', { number: returned.number, total: returned.total, refunded: returned.refunded })}{' '}
            <Link
              to={`/sales/${returns.find((r) => r.invoice_number === returned.number)?.id ?? ''}`}
              className="font-semibold underline"
            >
              {t('returns.print')}
            </Link>
          </Alert>
        </div>
      )}
      {h.notes && h.doc_type === 'credit_note' && h.status === 'finalized' && (
        <p className="mb-3 text-sm text-slate-600">
          {t('common.reason')}: {h.notes}
        </p>
      )}
      {h.void_reason && h.status === 'voided' && (
        <p className="mb-3 text-sm text-slate-600">
          {t('sales.voidReason')}: {h.void_reason}
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-[1fr_auto]">
        <div className="space-y-4">
          <Table>
            <thead>
              <tr>
                <Th>{t('common.item')}</Th>
                <Th end>{t('common.quantity')}</Th>
                <Th end>{t('pos.price')}</Th>
                <Th end>{t('pos.discount')}</Th>
                <Th end>{t('common.vat')}</Th>
                <Th end>{t('common.total')}</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((i) => (
                <tr key={i.id}>
                  <Td>
                    <div>{name(i.name_en, i.name_ar)}</div>
                    <Code>{i.sku}</Code>
                  </Td>
                  <Td end>
                    <QtyText value={i.quantity} />
                  </Td>
                  <Td end>
                    <MoneyText value={i.unit_price} />
                  </Td>
                  <Td end>
                    <MoneyText value={Money.of(i.line_discount).plus(i.invoice_discount).toString()} />
                  </Td>
                  <Td end>
                    <MoneyText value={i.line_vat} />
                  </Td>
                  <Td end>
                    <MoneyText value={i.line_total} />
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Card>
            <dl className="grid grid-cols-2 gap-y-1 text-sm sm:max-w-sm">
              <dt className="text-slate-600">{t('common.subtotal')}</dt>
              <dd className="text-end">
                <MoneyText value={h.subtotal} />
              </dd>
              <dt className="text-slate-600">{t('pos.discount')}</dt>
              <dd className="text-end">
                <MoneyText value={h.discount_total} />
              </dd>
              <dt className="text-slate-600">{t('common.vat')}</dt>
              <dd className="text-end">
                <MoneyText value={h.vat_total} />
              </dd>
              <dt className="font-semibold">{t('common.total')}</dt>
              <dd className="text-end font-semibold">
                <MoneyText value={h.grand_total} />
              </dd>
              <dt className="text-slate-600">{t('sales.paid')}</dt>
              <dd className="text-end">
                <MoneyText value={h.amount_paid} />
              </dd>
              {!Money.of(h.balance_due).isZero() && (
                <>
                  <dt className="text-slate-600">{t('sales.balance')}</dt>
                  <dd className="text-end">
                    <MoneyText value={h.balance_due} />
                  </dd>
                </>
              )}
              {sale.data.collected && !Money.of(sale.data.collected).isZero() && (
                <>
                  <dt className="text-slate-600">{t('account.paidLater')}</dt>
                  <dd className="text-end">
                    <MoneyText value={sale.data.collected} />
                  </dd>
                </>
              )}
              {!credited.isZero() && (
                <>
                  <dt className="text-slate-600">{t('returns.creditedRow')}</dt>
                  <dd className="text-end">
                    <MoneyText value={credited.toString()} />
                  </dd>
                </>
              )}
              {!settled.isZero() && (
                <>
                  <dt className="font-semibold">{t('account.open')}</dt>
                  <dd className="text-end font-semibold">
                    <MoneyText value={Money.of(h.balance_due).minus(settled).toString()} />
                  </dd>
                </>
              )}
            </dl>
            {h.customer_id && !Money.of(h.balance_due).isZero() && (
              <Link
                to={`/customers/${h.customer_id}`}
                className="mt-2 inline-block text-sm font-semibold text-brand-700 hover:underline"
              >
                {t('account.view')}
              </Link>
            )}
            <h2 className="mb-1 mt-4 text-sm font-semibold">{t('sales.payments')}</h2>
            {payments.length === 0 ? (
              <p className="text-sm text-slate-500">{t('sales.noPayments')}</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {payments.map((p) => (
                  <li key={p.id} className="flex justify-between gap-2">
                    <span>
                      {t(`sales.method.${p.method}`)}
                      {p.reference && (
                        <span className="ms-2">
                          <Code>{p.reference}</Code>
                        </span>
                      )}
                    </span>
                    <MoneyText value={p.amount} />
                  </li>
                ))}
              </ul>
            )}
            {h.customer_snapshot && (
              <p className="mt-4 text-sm">
                {t('sales.customer')}: <span className="font-medium">{h.customer_snapshot.name}</span>
                {h.customer_snapshot.mobile && (
                  <span className="ms-2">
                    <Code>{h.customer_snapshot.mobile}</Code>
                  </span>
                )}
              </p>
            )}
          </Card>
        </div>
        <Card className="lg:w-[24rem]">
          <SalePrint businessId={businessId} saleId={id} />
        </Card>
      </div>

      {canReturn && (
        <ReturnModal
          saleId={id}
          open={returning}
          onClose={() => setReturning(false)}
          onDone={(r) => {
            setReturning(false)
            setReturned({ number: r.invoice_number, total: r.total, refunded: r.refunded })
            void afterReturn()
          }}
        />
      )}
      <Modal open={voiding} title={t('sales.voidTitle')} onClose={() => setVoiding(false)}>
        <form
          className="space-y-3"
          onSubmit={(e: FormEvent) => {
            e.preventDefault()
            setError('')
            if (reason.trim().length < 3) return setError(t('errors.reason_required'))
            doVoid.mutate()
          }}
        >
          <p className="text-sm text-slate-600">{t('sales.voidHelp')}</p>
          {error && <Alert>{error}</Alert>}
          <TextField label={t('common.reason')} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setVoiding(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="danger" loading={doVoid.isPending}>
              {t('sales.voidConfirm')}
            </Button>
          </div>
        </form>
      </Modal>
    </AppLayout>
  )
}

// ---------------------------------------------------------------------------
// Proformas
// ---------------------------------------------------------------------------
export function ProformasPage() {
  const { t, i18n } = useTranslation()
  const errorText = useErrorText()
  const { businessId, canWrite } = useBusiness()
  const userId = useAuth().session?.user.id ?? ''
  const query = useQuery({
    queryKey: ['proformas', businessId, 'copy'],
    queryFn: () =>
      orOfflineCopy(
        () => salesService.proformas(businessId),
        () => cachedHeaders('proforma', businessId, userId),
      ),
    networkMode: 'always',
  })
  const list = { ...query, data: query.data?.data }
  return (
    <AppLayout>
      <PageHeader
        title={t('proformas.title')}
        actions={
          canWrite('proforma.write') && (
            <Link
              to="/proformas/new"
              className="inline-flex min-h-11 items-center rounded-lg bg-brand-700 px-4 text-sm font-semibold text-on-brand hover:bg-brand-800"
            >
              {t('proformas.new')}
            </Link>
          )
        }
      />
      <SalesNav />
      {list.isError && <Alert>{errorText(list.error)}</Alert>}
      {query.data?.offline && (
        <div className="mb-3">
          <Alert tone="info">{t('offlineDocs.list')}</Alert>
        </div>
      )}
      {list.isPending ? (
        <Spinner />
      ) : (list.data ?? []).length === 0 ? (
        <EmptyState>{t('proformas.empty')}</EmptyState>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>{t('proformas.number')}</Th>
              <Th>{t('proformas.issueDate')}</Th>
              <Th>{t('sales.customer')}</Th>
              <Th>{t('proformas.validUntil')}</Th>
              <Th end>{t('common.total')}</Th>
              <Th>{t('common.status')}</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {list.data!.map((p) => (
              <tr key={p.id} className="hover:bg-slate-50">
                <Td>
                  <Link to={`/proformas/${p.id}`} className="text-brand-700 hover:underline">
                    <Code>{p.number}</Code>
                  </Link>
                </Td>
                <Td>{formatDate(p.issue_date, i18n.language as Language)}</Td>
                <Td>{p.customer_snapshot?.name ?? '—'}</Td>
                <Td>{p.valid_until ? formatDate(p.valid_until, i18n.language as Language) : '—'}</Td>
                <Td end>
                  <MoneyText value={p.grand_total} />
                </Td>
                <Td>
                  <Badge tone={proformaTone[p.status]}>{t(`proformas.status.${p.status}`)}</Badge>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </AppLayout>
  )
}

export function ProformaEditorPage() {
  const { id } = useParams()
  const { t } = useTranslation()
  const errorText = useErrorText()
  const name = useLocalName()
  const userId = useAuth().session?.user.id ?? ''
  const pfQuery = useQuery({
    // Own key: the POS's ['proforma', id] holds the proforma itself.
    queryKey: ['proforma', id, 'copy'],
    queryFn: () =>
      orOfflineCopy(
        () => salesService.proforma(id!),
        () => cachedProforma(userId, id!),
      ),
    enabled: Boolean(id),
    networkMode: 'always',
  })
  const pf = { ...pfQuery, data: pfQuery.data?.data }
  if (!id) return <ProformaEditor key="new" initial={emptyCart()} />
  if (pf.isError)
    return (
      <AppLayout>
        <Alert>{navigator.onLine ? errorText(pf.error) : t('offlineDocs.missing')}</Alert>
      </AppLayout>
    )
  if (!pf.data) return <Spinner />
  return (
    <ProformaEditor
      key={`${id}:${pf.data.header.version}`}
      initial={proformaCart(pf.data.header, pf.data.items, name)}
      header={pf.data.header}
      items={pf.data.items}
      offline={pfQuery.data?.offline === true}
    />
  )
}

function proformaCart(
  header: ProformaHeader,
  items: ProformaItem[],
  name: (en: string | null | undefined, ar: string | null | undefined) => string,
): Cart {
  return {
    lines: items.map((i) => proformaLine(i, name(i.name_en, i.name_ar))),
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
}

function ProformaEditor({
  initial,
  header,
  items,
  offline = false,
}: {
  initial: Cart
  header?: ProformaHeader
  items?: ProformaItem[]
  /** Shown from this device's offline copy: view and print only. */
  offline?: boolean
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const errorText = useErrorText()
  const { businessId, membership, can, canWrite } = useBusiness()
  const taxes = useTaxes(businessId)
  const units = useUnits(businessId)
  const profile = useBusinessProfile(businessId)
  const branches = useBranches(businessId)
  const [cart, setCart] = useState<Cart>(initial)
  const [validUntil, setValidUntil] = useState(header?.valid_until ?? '')
  const [notes, setNotes] = useState(header?.notes ?? '')
  const [picking, setPicking] = useState(false)
  const [printing, setPrinting] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')

  const usable = (branches.data ?? []).filter(
    (b) => b.is_active && (!membership.branch_ids || membership.branch_ids.includes(b.id)),
  )
  const [branchId, setBranchId] = useState(header?.branch_id ?? '')
  const branch = branchId || usable[0]?.id || ''
  const editable = !offline && (!header || header.status === 'draft' || header.status === 'sent')
  const writable = !offline && canWrite('proforma.write')
  const canDiscount = can('sale.discount')
  const rates = Object.fromEntries((taxes.data ?? []).map((x) => [x.code, x.rate]))
  const totals = cartTotals(cart, rates, profile.data?.vat_registered ?? false)
  const discountBlocked = !canDiscount && needsDiscountPermission(cart)

  const save = useMutation({
    mutationFn: () =>
      salesService.saveProforma({
        id: header?.id,
        version: header?.version,
        business_id: businessId,
        branch_id: branch,
        customer_id: cart.customer?.id ?? null,
        valid_until: validUntil || null,
        notes,
        invoice_discount: invoiceDiscountAmount(cart),
        lines: toSaleLines(cart),
      }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ['proformas', businessId] })
      await qc.invalidateQueries({ queryKey: ['proforma', r.id] })
      setInfo(t('proformas.saved', { number: r.number }))
      if (!header) navigate(`/proformas/${r.id}`, { replace: true })
    },
    onError: (e) => setError(errorText(e)),
  })

  const status = useMutation({
    mutationFn: (s: 'sent' | 'accepted' | 'cancelled') => salesService.setProformaStatus(header!.id, s),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['proformas', businessId] })
      await qc.invalidateQueries({ queryKey: ['proforma', header!.id] })
    },
    onError: (e) => setError(errorText(e)),
  })

  const [pricing, setPricing] = useState<CartItemSource | null>(null)
  const [oneOff, setOneOff] = useState(false)
  const onPick = (p: Parameters<Parameters<typeof ProductPicker>[0]['onPick']>[0]) => {
    const allows = units.data?.find((u) => u.id === p.unit_id)?.allows_decimal ?? false
    const item = toCartItem(p, allows)
    if (item.open_price) setPricing(item)
    else setCart((c) => addItem(c, item, p.quantity ?? '1'))
  }

  const branchObj = branches.data?.find((b) => b.id === branch)
  const model =
    header && items && profile.data
      ? buildProformaReceipt(
          header,
          items,
          profile.data,
          branchObj ? branchLabel(branchObj, arabicDocs(profile.data.settings)) : '',
        )
      : null

  return (
    <AppLayout>
      <PageHeader
        title={header ? `${t('proformas.proforma')} ${header.number}` : t('proformas.new')}
        actions={
          header && (
            <div className="flex flex-wrap gap-2">
              <Badge tone={proformaTone[header.status]}>{t(`proformas.status.${header.status}`)}</Badge>
              {model && (
                <Button variant="secondary" onClick={() => setPrinting(true)}>
                  {t('proformas.print')}
                </Button>
              )}
              {header.converted_sale_id && (
                <Link
                  to={`/sales/${header.converted_sale_id}`}
                  className="min-h-11 content-center text-sm text-brand-700 hover:underline"
                >
                  {t('proformas.viewSale')}
                </Link>
              )}
            </div>
          )
        }
      />
      <SalesNav />
      {info && (
        <div className="mb-3">
          <Alert tone="success">{info}</Alert>
        </div>
      )}
      {error && (
        <div className="mb-3">
          <Alert>{error}</Alert>
        </div>
      )}
      {!editable && (
        <div className="mb-3">
          <Alert tone="info">{offline ? t('offlineDocs.detail') : t('proformas.readOnly')}</Alert>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
        <section className="space-y-3">
          {editable && writable && (
            <Card>
              <ProductPicker businessId={businessId} onPick={onPick} />
              <Button variant="ghost" className="mt-2" onClick={() => setOneOff(true)}>
                + {t('proformas.addOneOff')}
              </Button>
              <CustomLineModal
                open={oneOff}
                taxes={taxes.data ?? []}
                vatRegistered={profile.data?.vat_registered ?? false}
                onClose={() => setOneOff(false)}
                onAdd={(line) => {
                  setCart((c) => addCustomLine(c, line))
                  setOneOff(false)
                }}
              />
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
          <CartLines
            cart={cart}
            onChange={editable && writable ? setCart : () => undefined}
            priced={totals.ok ? totals.priced : null}
            canDiscount={canDiscount && editable && writable}
            vat={profile.data?.vat_registered && editable && writable ? (taxes.data ?? []) : undefined}
          />
        </section>
        <aside className="space-y-3">
          <Card>
            <div className="space-y-3">
              {usable.length > 1 && (
                <label className="block text-sm">
                  <span className="text-slate-700">{t('common.branch')}</span>
                  <select
                    className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2"
                    value={branch}
                    disabled={!editable}
                    onChange={(e) => setBranchId(e.target.value)}
                  >
                    {usable.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name_en}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-xs text-slate-500">{t('pos.customer')}</div>
                  <div className="font-medium">{cart.customer?.name ?? '—'}</div>
                </div>
                {editable && writable && (
                  <Button variant="secondary" onClick={() => setPicking(true)}>
                    {cart.customer ? t('pos.changeCustomer') : t('common.select')}
                  </Button>
                )}
              </div>
              <TextField
                label={t('proformas.validUntil')}
                type="date"
                optional
                value={validUntil}
                disabled={!editable}
                onChange={(e) => setValidUntil(e.target.value)}
              />
              <TextArea
                label={t('common.notes')}
                optional
                value={notes}
                disabled={!editable}
                onChange={(e) => setNotes(e.target.value)}
              />
              {canDiscount && editable && (
                <DiscountField
                  label={t('pos.invoiceDiscount')}
                  value={cart.invoice_discount}
                  pct={Boolean(cart.invoice_discount_pct)}
                  onChange={(v) => setCart({ ...cart, invoice_discount: v })}
                  onModeChange={(pct) => setCart(setInvoiceDiscountPct(cart, pct))}
                />
              )}
            </div>
          </Card>
          <Card>
            {totals.ok ? (
              <dl className="space-y-1 text-sm">
                <div className="flex justify-between">
                  <dt className="text-slate-600">{t('common.subtotal')}</dt>
                  <dd>
                    <MoneyText value={totals.priced.subtotal} />
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-600">{t('common.vat')}</dt>
                  <dd>
                    <MoneyText value={totals.priced.vat_total} />
                  </dd>
                </div>
                <div className="flex justify-between border-t border-slate-200 pt-1 text-lg font-bold">
                  <dt>{t('common.total')}</dt>
                  <dd>
                    <MoneyText value={totals.priced.grand_total} />
                  </dd>
                </div>
              </dl>
            ) : (
              <Alert>{t(`errors.${totals.error}`)}</Alert>
            )}
            {discountBlocked && <Alert tone="warning">{t('pos.discountLocked')}</Alert>}
            <div className="mt-3 grid gap-2">
              {editable && writable && (
                <Button
                  loading={save.isPending}
                  disabled={cart.lines.length === 0 || !totals.ok || discountBlocked || !branch}
                  onClick={() => {
                    setError('')
                    setInfo('')
                    save.mutate()
                  }}
                >
                  {t('proformas.save')}
                </Button>
              )}
              {header && !offline && !['converted', 'cancelled'].includes(header.status) && can('sale.create') && (
                <Button variant="secondary" onClick={() => navigate(`/pos?proforma=${header.id}`)}>
                  {t('proformas.convert')}
                </Button>
              )}
              {header && writable && header.status === 'draft' && (
                <Button variant="ghost" onClick={() => status.mutate('sent')}>
                  {t('proformas.markSent')}
                </Button>
              )}
              {header && writable && (header.status === 'draft' || header.status === 'sent') && (
                <Button variant="ghost" onClick={() => status.mutate('accepted')}>
                  {t('proformas.markAccepted')}
                </Button>
              )}
              {header && writable && !['converted', 'cancelled'].includes(header.status) && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    if (window.confirm(t('proformas.cancelConfirm'))) status.mutate('cancelled')
                  }}
                >
                  {t('proformas.cancel')}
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
        onPick={(c) => setCart((x) => ({ ...x, customer: c }))}
      />
      <Modal open={printing} title={t('proformas.print')} onClose={() => setPrinting(false)}>
        {printing && model && <DocumentPrint model={model} />}
        <div className="flex justify-end">
          <Button variant="secondary" onClick={() => setPrinting(false)}>
            {t('common.close')}
          </Button>
        </div>
      </Modal>
    </AppLayout>
  )
}

// ---------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------
type CustomerForm = {
  id?: string
  name: string
  mobile: string
  email: string
  vat_number: string
  notes: string
  is_active: boolean
}

export function CustomersPage() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId, canWrite, can } = useBusiness()
  const [text, setText] = useState('')
  const q = useDebounced(text.trim())
  const list = useQuery({
    queryKey: ['customers', businessId, q, 'page'],
    queryFn: () => salesService.customers(businessId, q, 200),
  })
  const ids = (list.data ?? []).map((c) => c.id)
  const balances = useQuery({
    queryKey: ['customer-balances', businessId, ids.join(',')],
    queryFn: () => salesService.customerBalances(businessId, ids),
    enabled: ids.length > 0 && (can('sale.view_all') || can('customer.write')),
  })
  const [edit, setEdit] = useState<CustomerForm | null>(null)
  const [error, setError] = useState('')

  const save = useMutation({
    mutationFn: async () => {
      const f = edit!
      const mobile = f.mobile.trim() ? normalizeMobile(f.mobile) : null
      if (mobile && !/^\+[1-9]\d{6,14}$/.test(mobile)) throw new AppError('invalid_mobile')
      if (!f.name.trim()) throw new AppError('required')
      await salesService.saveCustomer({
        id: f.id,
        business_id: businessId,
        name: f.name.trim(),
        mobile,
        email: f.email.trim() || null,
        vat_number: f.vat_number.trim() || null,
        notes: f.notes.trim() || null,
        is_active: f.is_active,
      })
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['customers', businessId] })
      setEdit(null)
    },
    onError: (e) => setError(errorText(e)),
  })

  const open = (c?: Customer) => {
    setError('')
    setEdit(
      c
        ? {
            id: c.id,
            name: c.name,
            mobile: c.mobile ?? '',
            email: c.email ?? '',
            vat_number: c.vat_number ?? '',
            notes: c.notes ?? '',
            is_active: c.is_active,
          }
        : { name: '', mobile: '', email: '', vat_number: '', notes: '', is_active: true },
    )
  }

  return (
    <AppLayout>
      <PageHeader
        title={t('customers.title')}
        actions={canWrite('customer.write') && <Button onClick={() => open()}>{t('customers.new')}</Button>}
      />
      <SalesNav />
      <div className="mb-3 max-w-sm">
        <TextField label={t('customers.search')} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {list.isError && <Alert>{errorText(list.error)}</Alert>}
      {list.isPending ? (
        <Spinner />
      ) : (list.data ?? []).length === 0 ? (
        <EmptyState>{t('customers.empty')}</EmptyState>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>{t('common.name')}</Th>
              <Th>{t('common.mobile')}</Th>
              <Th>{t('customers.vatNumber')}</Th>
              <Th end>{t('customers.balance')}</Th>
              <Th>{t('common.status')}</Th>
              <Th />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {list.data!.map((c) => (
              <tr key={c.id}>
                <Td className="font-medium">
                  {can('sale.view_all') || can('customer.write') ? (
                    <Link to={`/customers/${c.id}`} className="text-brand-700 hover:underline">
                      {c.name}
                    </Link>
                  ) : (
                    c.name
                  )}
                </Td>
                <Td>{c.mobile ? <Code>{c.mobile}</Code> : '—'}</Td>
                <Td>{c.vat_number ? <Code>{c.vat_number}</Code> : '—'}</Td>
                <Td end>
                  <MoneyText value={balances.data?.[c.id] ?? '0.000'} />
                </Td>
                <Td>
                  <Badge tone={c.is_active ? 'green' : 'slate'}>{c.is_active ? t('common.active') : t('common.inactive')}</Badge>
                </Td>
                <Td end>
                  {canWrite('customer.write') && (
                    <Button variant="ghost" onClick={() => open(c)}>
                      {t('common.edit')}
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      <Modal open={Boolean(edit)} title={edit?.id ? t('customers.edit') : t('customers.new')} onClose={() => setEdit(null)}>
        {edit && (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault()
              save.mutate()
            }}
            noValidate
          >
            {error && <Alert>{error}</Alert>}
            <TextField
              label={t('common.name')}
              value={edit.name}
              onChange={(e) => setEdit({ ...edit, name: e.target.value })}
              required
            />
            <TextField
              label={t('common.mobile')}
              optional
              inputMode="tel"
              value={edit.mobile}
              onChange={(e) => setEdit({ ...edit, mobile: e.target.value })}
              ltr
            />
            <TextField
              label={t('common.email')}
              optional
              type="email"
              value={edit.email}
              onChange={(e) => setEdit({ ...edit, email: e.target.value })}
              ltr
            />
            <TextField
              label={t('customers.vatNumber')}
              optional
              value={edit.vat_number}
              onChange={(e) => setEdit({ ...edit, vat_number: e.target.value })}
              ltr
            />
            <TextArea
              label={t('common.notes')}
              optional
              value={edit.notes}
              onChange={(e) => setEdit({ ...edit, notes: e.target.value })}
            />
            <Checkbox
              label={t('common.active')}
              checked={edit.is_active}
              onChange={(e) => setEdit({ ...edit, is_active: e.target.checked })}
            />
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
    </AppLayout>
  )
}
