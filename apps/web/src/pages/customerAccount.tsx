import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useBranches, useBusiness, useBusinessLogo, useBusinessProfile } from '../app/business'
import { AppLayout } from '../app/layouts'
import { useErrorText } from '../components/hooks'
import { PaymentReceiptDoc, PrintPortal } from '../components/Receipt'
import { PdfShareButton } from '../components/SalePrint'
import { SalesNav } from '../components/SalesNav'
import { PeriodPicker, StatementToolbar } from '../components/StatementToolbar'
import {
  Alert,
  Badge,
  Button,
  Card,
  Code,
  EmptyState,
  Modal,
  MoneyText,
  PageHeader,
  SelectField,
  Spinner,
  Table,
  Td,
  TextField,
  Th,
} from '../components/ui'
import { toAppError } from '../data/api/errors'
import {
  salesService,
  type CustomerReceipt,
  type CustomerStatement,
  type PaymentMethod,
  type ReceiptPaper,
} from '../data/api/sales'
import { parseDecimal } from '../domain/lines'
import { Money, normalizeDigits } from '../domain/money'
import { localToday } from '../domain/overview'
import { arabicDocs, branchLabel, buildPaymentReceipt, buildStatement, type PaymentReceiptModel } from '../domain/receipt'
import { formatDate } from '../i18n/format'
import type { Language } from '../i18n'

const METHODS: PaymentMethod[] = ['cash', 'card', 'bank_transfer']
const PAPERS: ReceiptPaper[] = ['80mm', '58mm', 'a4']

/**
 * One customer's account: what they owe, open invoices, history, and payments received against
 * their credit (with a printable receipt).
 */
export function CustomerAccountPage() {
  const { id = '' } = useParams()
  const { t, i18n } = useTranslation()
  const lang = i18n.language as Language
  const errorText = useErrorText()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { businessId, canWrite } = useBusiness()
  const profile = useBusinessProfile(businessId)
  const logo = useBusinessLogo(businessId)
  // Statement period: "from" empty = since the first entry; "to" defaults to today.
  const [period, setPeriod] = useState(() => ({ from: '', to: localToday() }))
  const [openedAt] = useState(() => new Date().toISOString())
  const st = useQuery({
    queryKey: ['customer-statement', businessId, id, period.from, period.to],
    queryFn: () => salesService.customerStatement(businessId, id, period.from, period.to),
    placeholderData: keepPreviousData,
  })
  const [receiving, setReceiving] = useState(false)
  const [printing, setPrinting] = useState<{ receipt: CustomerReceipt; balance: string | null } | null>(null)
  const [error, setError] = useState('')

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['customer-statement', businessId, id] })
    await qc.invalidateQueries({ queryKey: ['customer-balances', businessId] })
    await qc.invalidateQueries({ queryKey: ['owner-dashboard', businessId] })
    await qc.invalidateQueries({ queryKey: ['cash-session', businessId] })
  }

  const voidIt = useMutation({
    mutationFn: ({ r, reason }: { r: CustomerReceipt; reason: string }) => salesService.voidReceipt(r.id, reason),
    onSuccess: refresh,
    onError: (e) => setError(errorText(e)),
  })

  if (st.isPending) return <Spinner />
  if (st.isError)
    return (
      <AppLayout>
        <Alert>{errorText(st.error)}</Alert>
      </AppLayout>
    )
  const s = st.data
  const owes = Money.of(s.balance).compare(Money.zero()) > 0
  const statement = profile.data
    ? {
        ...buildStatement('customer', s.customer, s, profile.data, openedAt),
        logo: logo.logo ?? null,
      }
    : null

  return (
    <AppLayout>
      <PageHeader
        title={s.customer.name}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => navigate('/customers')}>
              {t('common.back')}
            </Button>
            {owes && canWrite('sale.create') && <Button onClick={() => setReceiving(true)}>{t('account.receive')}</Button>}
          </div>
        }
      />
      <SalesNav />
      <div className="space-y-4">
        <Card>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <div className="text-sm text-slate-500">{t('account.balance')}</div>
              <div className={`text-3xl font-bold ${owes ? 'text-red-700' : 'text-slate-900'}`}>
                <MoneyText value={s.balance} />
              </div>
            </div>
            <div className="text-sm text-slate-600">
              {s.customer.mobile && <Code>{s.customer.mobile}</Code>}
              {s.customer.vat_number && (
                <div>
                  {t('customers.vatNumber')}: <Code>{s.customer.vat_number}</Code>
                </div>
              )}
            </div>
          </div>
        </Card>
        {error && <Alert>{error}</Alert>}

        <section className="space-y-2">
          <h2 className="font-semibold">{t('account.openInvoices')}</h2>
          {s.open_invoices.length === 0 ? (
            <EmptyState>{t('account.noOpenInvoices')}</EmptyState>
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>{t('sales.number')}</Th>
                  <Th>{t('common.date')}</Th>
                  <Th end>{t('account.total')}</Th>
                  <Th end>{t('account.onCredit')}</Th>
                  <Th end>{t('account.paidLater')}</Th>
                  <Th end>{t('account.open')}</Th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {s.open_invoices.map((o) => (
                  <tr key={o.sale_id}>
                    <Td>
                      <Link to={`/sales/${o.sale_id}`} className="font-medium text-brand-700 hover:underline">
                        <Code>{o.invoice_number}</Code>
                      </Link>
                    </Td>
                    <Td>{formatDate(o.date, lang)}</Td>
                    <Td end>
                      <MoneyText value={o.total} />
                    </Td>
                    <Td end>
                      <MoneyText value={o.on_credit} />
                    </Td>
                    <Td end>
                      <MoneyText value={o.collected} />
                    </Td>
                    <Td end className="font-semibold">
                      <MoneyText value={o.open} />
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </section>

        <section className="space-y-2">
          <h2 className="font-semibold">{t('account.receipts')}</h2>
          {s.receipts.length === 0 ? (
            <EmptyState>{t('account.noReceipts')}</EmptyState>
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>{t('sales.number')}</Th>
                  <Th>{t('common.date')}</Th>
                  <Th>{t('account.method')}</Th>
                  <Th end>{t('account.amount')}</Th>
                  <Th>{t('common.status')}</Th>
                  <Th />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {s.receipts.map((r) => (
                  <tr key={r.id}>
                    <Td>
                      <Code>{r.number}</Code>
                      {r.reference && <div className="text-xs text-slate-500">{r.reference}</div>}
                    </Td>
                    <Td>{formatDate(r.created_at, lang)}</Td>
                    <Td>{t(`sales.method.${r.method}`)}</Td>
                    <Td end>
                      <MoneyText value={r.amount} />
                    </Td>
                    <Td>
                      {r.status === 'voided' ? (
                        <span title={r.void_reason ?? ''}>
                          <Badge tone="red">{t('account.voided')}</Badge>
                        </span>
                      ) : (
                        <Badge tone="green">{t('account.posted')}</Badge>
                      )}
                    </Td>
                    <Td end>
                      <div className="flex justify-end gap-1">
                        <Button variant="ghost" onClick={() => setPrinting({ receipt: r, balance: null })}>
                          {t('account.print')}
                        </Button>
                        {r.status === 'posted' && canWrite('sale.void') && (
                          <Button
                            variant="ghost"
                            className="text-red-700"
                            loading={voidIt.isPending && voidIt.variables?.r.id === r.id}
                            onClick={() => {
                              setError('')
                              const reason = prompt(t('account.voidReason'))
                              if (reason?.trim()) voidIt.mutate({ r, reason: reason.trim() })
                            }}
                          >
                            {t('account.void')}
                          </Button>
                        )}
                      </div>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </section>

        <section className="space-y-2">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 className="font-semibold">{t('statement.title')}</h2>
            {statement && <StatementToolbar model={statement} />}
          </div>
          <PeriodPicker from={period.from} to={period.to} onChange={(from, to) => setPeriod({ from, to })} />
          <Table>
            <thead>
              <tr>
                <Th>{t('common.date')}</Th>
                <Th>{t('account.entry')}</Th>
                <Th end>{t('account.debit')}</Th>
                <Th end>{t('account.credit')}</Th>
                <Th end>{t('account.balance')}</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              <tr>
                <Td>{s.period.from ? formatDate(s.period.from, lang) : ''}</Td>
                <Td className="font-medium">{t('statement.opening')}</Td>
                <Td />
                <Td />
                <Td end className="font-medium">
                  <MoneyText value={s.period.opening} />
                </Td>
              </tr>
              {s.entries.map((e) => (
                <tr key={`${e.kind}-${e.id}`}>
                  <Td>{formatDate(e.date, lang)}</Td>
                  <Td>
                    {t(`account.kind.${e.kind}`)}{' '}
                    {e.kind === 'invoice' || e.kind === 'credit_note' ? (
                      <Link to={`/sales/${e.id}`} className="text-brand-700 hover:underline">
                        <Code>{e.number}</Code>
                      </Link>
                    ) : (
                      <Code>{e.number}</Code>
                    )}
                  </Td>
                  <Td end>{e.debit ? <MoneyText value={e.debit} /> : ''}</Td>
                  <Td end>{e.credit ? <MoneyText value={e.credit} /> : ''}</Td>
                  <Td end className="font-medium">
                    <MoneyText value={e.balance} />
                  </Td>
                </tr>
              ))}
              <tr>
                <Td>{formatDate(s.period.to, lang)}</Td>
                <Td className="font-semibold">{t('statement.closing')}</Td>
                <Td />
                <Td />
                <Td end className="font-semibold">
                  <MoneyText value={s.period.closing} />
                </Td>
              </tr>
            </tbody>
          </Table>
          {s.entries.length === 0 && <p className="text-sm text-slate-500">{t('statement.noEntries')}</p>}
          {s.period.truncated && <p className="text-xs text-slate-500">{t('statement.truncated')}</p>}
        </section>
      </div>

      {receiving && (
        <ReceivePaymentModal
          statement={s}
          onClose={() => setReceiving(false)}
          onDone={async (receipt, balance) => {
            setReceiving(false)
            await refresh()
            setPrinting({ receipt, balance })
          }}
        />
      )}
      {printing && (
        <ReceiptPrintModal
          receipt={printing.receipt}
          balance={printing.balance}
          customer={{ name: s.customer.name, mobile: s.customer.mobile }}
          onClose={() => setPrinting(null)}
        />
      )}
    </AppLayout>
  )
}

function ReceivePaymentModal({
  statement,
  onClose,
  onDone,
}: {
  statement: CustomerStatement
  onClose: () => void
  onDone: (receipt: CustomerReceipt, balance: string | null) => void
}) {
  const { t } = useTranslation()
  const errorText = useErrorText()
  const { businessId, membership } = useBusiness()
  const branches = useBranches(businessId)
  const usable = (branches.data ?? []).filter(
    (b) => b.is_active && (!membership.branch_ids || membership.branch_ids.includes(b.id)),
  )
  const [branchId, setBranchId] = useState('')
  const branch = branchId || usable[0]?.id || ''
  const [amount, setAmount] = useState(statement.balance)
  const [method, setMethod] = useState<PaymentMethod>('cash')
  const [tendered, setTendered] = useState('')
  const [reference, setReference] = useState('')
  const [error, setError] = useState('')
  const [needsDrawer, setNeedsDrawer] = useState(false)
  // One key per form, so pressing again after a timeout never records the payment twice.
  const [key] = useState(() => crypto.randomUUID())
  // "Choose invoices": the payment is locked to the invoices picked, with an amount for each.
  const [choose, setChoose] = useState(false)
  const [picks, setPicks] = useState<Record<string, string>>({})

  const clean = (v: string) => normalizeDigits(v).replace(/,/g, '').trim()
  const openOf = (saleId: string) => statement.open_invoices.find((o) => o.sale_id === saleId)
  const chosen = Object.entries(picks)
    .filter(([, v]) => v.trim() !== '')
    .map(([saleId, v]) => ({ sale_id: saleId, amount: parseDecimal(clean(v), 3) }))
  const badPick = chosen.find(
    (p) =>
      p.amount === null ||
      Money.of(p.amount).compare(Money.zero()) <= 0 ||
      Money.of(p.amount).compare(Money.of(openOf(p.sale_id)?.open ?? '0')) > 0,
  )
  const pickedTotal = chosen.reduce((sum, p) => (p.amount === null ? sum : sum.plus(p.amount)), Money.zero()).toString()
  const value = choose ? (chosen.length > 0 && !badPick ? pickedTotal : null) : parseDecimal(clean(amount), 3)
  const tenderedValue = tendered.trim() ? parseDecimal(clean(tendered), 3) : null
  const problem =
    choose && chosen.length === 0
      ? t('account.pickOne')
      : choose && badPick
        ? t('account.pickTooMuch', { number: openOf(badPick.sale_id)?.invoice_number ?? '' })
        : value === null || Money.of(value).compare(Money.zero()) <= 0
          ? t('errors.invalid_amount')
          : Money.of(value).compare(Money.of(statement.balance)) > 0
            ? t('account.tooMuch', { amount: statement.balance })
            : method === 'cash' &&
                tendered.trim() &&
                (tenderedValue === null || Money.of(tenderedValue).compare(Money.of(value)) < 0)
              ? t('account.tenderedTooLow')
              : ''
  const change =
    method === 'cash' && value !== null && tenderedValue !== null && Money.of(tenderedValue).compare(Money.of(value)) >= 0
      ? Money.of(tenderedValue).minus(Money.of(value)).toString()
      : null

  const save = useMutation({
    mutationFn: () =>
      salesService.receivePayment({
        business_id: businessId,
        branch_id: branch,
        customer_id: statement.customer.id,
        idempotency_key: key,
        method,
        amount: value!,
        tendered: method === 'cash' && tenderedValue ? tenderedValue : undefined,
        reference: method === 'cash' ? undefined : reference.trim() || undefined,
        allocations: choose ? chosen.map((p) => ({ sale_id: p.sale_id, amount: p.amount! })) : undefined,
      }),
    onSuccess: (r) =>
      onDone(
        {
          id: r.id,
          number: r.number,
          date: '',
          branch_id: branch,
          method,
          amount: r.amount,
          reference: method === 'cash' ? null : reference.trim() || null,
          notes: null,
          status: 'posted',
          void_reason: null,
          created_at: new Date().toISOString(),
          allocations: r.allocations,
        },
        r.balance,
      ),
    onError: (e) => {
      setNeedsDrawer(toAppError(e).key === 'cash_session_required')
      setError(errorText(e))
    },
  })

  return (
    <Modal open title={t('account.receiveTitle', { name: statement.customer.name })} onClose={onClose}>
      <form
        className="space-y-3"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          setError('')
          if (problem) return setError(problem)
          save.mutate()
        }}
      >
        <p className="text-sm text-slate-600">
          {t('account.owes')} <MoneyText value={statement.balance} />
        </p>
        {usable.length > 1 && (
          <SelectField label={t('common.branch')} value={branch} onChange={(e) => setBranchId(e.target.value)}>
            {usable.map((b) => (
              <option key={b.id} value={b.id}>
                {branchLabel(b)}
              </option>
            ))}
          </SelectField>
        )}
        <div role="radiogroup" aria-label={t('account.applyTo')} className="flex flex-wrap gap-2">
          {[false, true].map((c) => (
            <button
              key={String(c)}
              type="button"
              role="radio"
              aria-checked={choose === c}
              onClick={() => setChoose(c)}
              className={`min-h-11 rounded-lg px-3 text-sm font-medium ring-1 ${
                choose === c ? 'bg-brand-50 text-brand-800 ring-brand-600' : 'text-slate-700 ring-slate-300 hover:bg-slate-50'
              }`}
            >
              {c ? t('account.chooseInvoices') : t('account.oldestFirst')}
            </button>
          ))}
        </div>
        {choose ? (
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-medium text-slate-700">{t('account.pickHint')}</legend>
            <ul className="max-h-64 divide-y divide-slate-100 overflow-auto rounded-lg ring-1 ring-slate-200">
              {statement.open_invoices.map((o) => {
                const picked = picks[o.sale_id] !== undefined
                return (
                  <li key={o.sale_id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                    <label className="flex min-w-0 flex-1 items-center gap-2">
                      <input
                        type="checkbox"
                        className="size-5"
                        checked={picked}
                        onChange={(e) => {
                          const next = { ...picks }
                          if (e.target.checked) next[o.sale_id] = o.open
                          else delete next[o.sale_id]
                          setPicks(next)
                        }}
                      />
                      <span className="min-w-0">
                        <Code>{o.invoice_number}</Code>
                        <span className="block text-xs text-slate-500">
                          {t('account.open')}: <MoneyText value={o.open} />
                        </span>
                      </span>
                    </label>
                    {picked && (
                      <input
                        aria-label={t('account.amountFor', { number: o.invoice_number })}
                        inputMode="decimal"
                        dir="ltr"
                        value={picks[o.sale_id]}
                        onChange={(e) => setPicks({ ...picks, [o.sale_id]: e.target.value })}
                        className="min-h-11 w-28 rounded-lg px-2 text-end tabular-nums ring-1 ring-slate-300"
                      />
                    )}
                  </li>
                )
              })}
            </ul>
            <p className="text-sm font-semibold">
              {t('account.pickedTotal')} <MoneyText value={pickedTotal} />
            </p>
          </fieldset>
        ) : (
          <TextField
            label={t('account.amount')}
            inputMode="decimal"
            ltr
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            hint={t('account.amountHint')}
          />
        )}
        <div role="radiogroup" aria-label={t('account.method')} className="flex flex-wrap gap-2">
          {METHODS.map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={method === m}
              onClick={() => setMethod(m)}
              className={`min-h-11 rounded-lg px-3 text-sm font-medium ring-1 ${
                method === m ? 'bg-brand-50 text-brand-800 ring-brand-600' : 'text-slate-700 ring-slate-300 hover:bg-slate-50'
              }`}
            >
              {t(`sales.method.${m}`)}
            </button>
          ))}
        </div>
        {method === 'cash' ? (
          <TextField
            label={t('account.tendered')}
            inputMode="decimal"
            ltr
            optional
            value={tendered}
            onChange={(e) => setTendered(e.target.value)}
            hint={change ? t('account.changeDue', { amount: change }) : undefined}
          />
        ) : (
          <TextField
            label={t('account.reference')}
            ltr
            optional
            value={reference}
            onChange={(e) => setReference(e.target.value)}
          />
        )}
        {error && (
          <Alert>
            {error}{' '}
            {needsDrawer && (
              <Link to="/pos/drawer" className="font-semibold underline">
                {t('pos.openSession')}
              </Link>
            )}
          </Alert>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" loading={save.isPending} disabled={!branch}>
            {t('account.confirmReceive')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

function ReceiptPrintModal({
  receipt,
  balance,
  customer,
  onClose,
}: {
  receipt: CustomerReceipt
  balance: string | null
  customer: { name: string; mobile: string | null }
  onClose: () => void
}) {
  const { t } = useTranslation()
  const { businessId } = useBusiness()
  const profile = useBusinessProfile(businessId)
  const branches = useBranches(businessId)
  const logo = useBusinessLogo(businessId)
  const [paper, setPaper] = useState<ReceiptPaper | null>(null)
  if (!profile.data) return null
  const branch = branches.data?.find((b) => b.id === receipt.branch_id) ?? branches.data?.[0]
  const base = buildPaymentReceipt(
    receipt,
    customer,
    profile.data,
    branch ? branchLabel(branch, arabicDocs(profile.data.settings)) : '',
    balance,
  )
  const model: PaymentReceiptModel = { ...base, paper: paper ?? base.paper, logo: logo.logo ?? null }
  return (
    <Modal open title={t('account.receiptTitle', { number: receipt.number })} onClose={onClose}>
      <div className="space-y-3">
        {balance !== null && <Alert tone="success">{t('account.received', { amount: receipt.amount, balance })}</Alert>}
        <div className="no-print flex flex-wrap items-center gap-2">
          {PAPERS.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setPaper(p)}
              aria-pressed={model.paper === p}
              className={`min-h-11 rounded-lg px-3 text-sm font-medium ring-1 ${
                model.paper === p
                  ? 'bg-brand-50 text-brand-800 ring-brand-600'
                  : 'text-slate-700 ring-slate-300 hover:bg-slate-50'
              }`}
            >
              {t(`settings.paperOptions.${p}`)}
            </button>
          ))}
          <Button onClick={() => window.print()} disabled={logo.loading}>
            {t('account.print')}
          </Button>
          <PdfShareButton fileName={receipt.number}>
            <PaymentReceiptDoc r={{ ...model, paper: 'a4' }} />
          </PdfShareButton>
          <Button variant="secondary" onClick={onClose}>
            {t('common.close')}
          </Button>
        </div>
        <div className="max-h-[50vh] overflow-auto rounded-lg bg-slate-100 p-3" aria-hidden="true">
          <div className={model.paper === 'a4' ? 'origin-top scale-[0.6] sm:scale-75' : ''}>
            <PaymentReceiptDoc r={model} />
          </div>
        </div>
        <PrintPortal paper={model.paper}>
          <PaymentReceiptDoc r={model} />
        </PrintPortal>
      </div>
    </Modal>
  )
}
