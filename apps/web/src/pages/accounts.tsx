import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useBranches, useBusiness, useBusinessProfile, useLocalName, useSuppliers } from '../app/business'
import { AppLayout } from '../app/layouts'
import { useErrorText } from '../components/hooks'
import { PeriodPicker } from '../components/StatementToolbar'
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
import {
  accountsService,
  type Bill,
  type BillMethod,
  type CategoryKind,
  type DailySales,
  type ExpenseCategory,
} from '../data/api/accounts'
import { Money, normalizeDigits } from '../domain/money'

const AMOUNT = /^\d+(\.\d{1,3})?$/
const clean = (v: string) => normalizeDigits(v).replace(/[^\d.]/g, '')
const amount = (v: string) => (v === '' ? '0' : v.replace(/\.$/, ''))
const validAmount = (v: string) => AMOUNT.test(amount(v))
const todayLocal = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Muscat' }).format(new Date())
const monthStart = (d: string) => `${d.slice(0, 8)}01`
const sum = (...v: string[]) => v.reduce((s, x) => s.plus(validAmount(x) ? amount(x) : '0'), Money.zero()).toString()
const METHODS: BillMethod[] = ['cash', 'card', 'bank_transfer', 'cheque']

/** Branches this user may record for (membership branch_ids null = all). */
function useMyBranches() {
  const { businessId, membership } = useBusiness()
  const branches = useBranches(businessId)
  const allowed = membership.branch_ids
  return (branches.data ?? []).filter((b) => b.is_active && (!allowed || allowed.length === 0 || allowed.includes(b.id)))
}

// ---------------------------------------------------------------------------
// Daily sales totals (/daily-sales)
// ---------------------------------------------------------------------------
/** Typed totals of a day's sales by payment method, for businesses that do not sell in the app. */
export function DailySalesPage() {
  const { t } = useTranslation()
  const name = useLocalName()
  const errorText = useErrorText()
  const { businessId, canWrite, can } = useBusiness()
  const branches = useMyBranches()
  const [branch, setBranch] = useState('')
  const branchId = branch || branches[0]?.id || ''
  const [date, setDate] = useState(todayLocal)
  const [to, setTo] = useState(todayLocal)
  const [from, setFrom] = useState(() => monthStart(todayLocal()))

  const list = useQuery({
    queryKey: ['daily-sales', businessId, branchId, from, to],
    queryFn: () => accountsService.dailySales(businessId, from, to, branchId),
    enabled: Boolean(branchId),
  })
  const day = useQuery({
    queryKey: ['daily-sales', businessId, branchId, date, date],
    queryFn: () => accountsService.dailySales(businessId, date, date, branchId),
    enabled: Boolean(branchId && date),
  })

  if (!can('sale.daily_totals'))
    return (
      <AppLayout>
        <Alert>{t('errors.forbidden')}</Alert>
      </AppLayout>
    )

  const rows = list.data ?? []
  const total = (k: keyof DailySales) => sum(...rows.map((r) => String(r[k])))
  return (
    <AppLayout>
      <PageHeader title={t('dailySales.title')} />
      <p className="mb-4 text-sm text-slate-600">{t('dailySales.help')}</p>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,24rem)_1fr]">
        <Card>
          <div className="mb-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
            {branches.length > 1 && (
              <SelectField label={t('common.branch')} value={branchId} onChange={(e) => setBranch(e.target.value)}>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {name(b.name_en, b.name_ar)}
                  </option>
                ))}
              </SelectField>
            )}
            <TextField
              label={t('dailySales.date')}
              type="date"
              value={date}
              max={todayLocal()}
              onChange={(e) => setDate(e.target.value)}
            />
          </div>
          {!branchId ? (
            <Alert>{t('dailySales.noBranch')}</Alert>
          ) : day.isError ? (
            <Alert>{errorText(day.error)}</Alert>
          ) : !day.data ? (
            <Spinner />
          ) : (
            <DayForm
              key={`${branchId}:${date}:${day.data[0]?.version ?? 0}`}
              branchId={branchId}
              date={date}
              existing={day.data[0] ?? null}
              readOnly={!canWrite('sale.daily_totals')}
            />
          )}
        </Card>

        <div className="space-y-3">
          <PeriodPicker
            from={from}
            to={to}
            onChange={(f, tt) => {
              setFrom(f || monthStart(tt))
              setTo(tt)
            }}
          />
          {list.isError ? (
            <Alert>{errorText(list.error)}</Alert>
          ) : !list.data ? (
            <Spinner />
          ) : rows.length === 0 ? (
            <EmptyState>{t('dailySales.empty')}</EmptyState>
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>{t('dailySales.date')}</Th>
                  <Th end>{t('sales.method.cash')}</Th>
                  <Th end>{t('sales.method.card')}</Th>
                  <Th end>{t('sales.method.bank_transfer')}</Th>
                  <Th end>{t('dailySales.credit')}</Th>
                  <Th end>{t('dailySales.total')}</Th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r) => (
                  <tr key={r.id}>
                    <Td>
                      <button
                        type="button"
                        className="min-h-11 font-medium text-brand-700 underline-offset-2 hover:underline"
                        onClick={() => setDate(r.business_date)}
                      >
                        <span dir="ltr">{r.business_date}</span>
                      </button>
                    </Td>
                    <Td end>
                      <MoneyText value={r.cash} />
                    </Td>
                    <Td end>
                      <MoneyText value={r.card} />
                    </Td>
                    <Td end>
                      <MoneyText value={r.bank_transfer} />
                    </Td>
                    <Td end>
                      <MoneyText value={r.credit} />
                    </Td>
                    <Td end className="font-semibold">
                      <MoneyText value={r.total} />
                    </Td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-slate-300 font-semibold">
                  <Td>{t('reports.total')}</Td>
                  {(['cash', 'card', 'bank_transfer', 'credit', 'total'] as const).map((k) => (
                    <Td key={k} end>
                      <MoneyText value={total(k)} />
                    </Td>
                  ))}
                </tr>
              </tfoot>
            </Table>
          )}
        </div>
      </div>
    </AppLayout>
  )
}

function DayForm({
  branchId,
  date,
  existing,
  readOnly,
}: {
  branchId: string
  date: string
  existing: DailySales | null
  readOnly: boolean
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId } = useBusiness()
  const vatRegistered = useBusinessProfile(businessId).data?.vat_registered ?? false
  const start = (v: string | undefined) => (v && !Money.of(v).isZero() ? v.replace(/\.?0+$/, '') : '')
  const [cash, setCash] = useState(start(existing?.cash))
  const [card, setCard] = useState(start(existing?.card))
  const [bank, setBank] = useState(start(existing?.bank_transfer))
  const [credit, setCredit] = useState(start(existing?.credit))
  const [vat, setVat] = useState(start(existing?.vat))
  const [notes, setNotes] = useState(existing?.notes ?? '')
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')
  const total = sum(cash, card, bank, credit)

  const save = useMutation({
    mutationFn: () =>
      accountsService.saveDailySales({
        business_id: businessId,
        branch_id: branchId,
        business_date: date,
        cash: amount(cash),
        card: amount(card),
        bank_transfer: amount(bank),
        credit: amount(credit),
        ...(vatRegistered ? { vat: amount(vat) } : {}),
        notes,
        ...(existing ? { version: existing.version } : {}),
      }),
    onSuccess: async (r) => {
      setSaved(r.id ? t('dailySales.saved') : t('dailySales.removed'))
      await qc.invalidateQueries({ queryKey: ['daily-sales', businessId] })
      await qc.invalidateQueries({ queryKey: ['report', businessId] })
    },
    onError: (e) => setError(errorText(e)),
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setSaved('')
    if (![cash, card, bank, credit, vat].every(validAmount)) return setError(t('errors.invalid_amount'))
    if (vatRegistered && Money.of(amount(vat)).compare(total) > 0) return setError(t('dailySales.vatTooHigh'))
    if (Money.of(total).isZero() && !existing) return setError(t('dailySales.nothing'))
    setError('')
    save.mutate()
  }

  const field = (label: string, value: string, set: (v: string) => void) => (
    <TextField
      label={label}
      inputMode="decimal"
      ltr
      placeholder="0"
      value={value}
      disabled={readOnly}
      onChange={(e) => {
        setSaved('')
        set(clean(e.target.value))
      }}
    />
  )

  return (
    <form className="space-y-3" onSubmit={submit} noValidate>
      <div className="grid grid-cols-2 gap-3">
        {field(t('sales.method.cash'), cash, setCash)}
        {field(t('sales.method.card'), card, setCard)}
        {field(t('sales.method.bank_transfer'), bank, setBank)}
        {field(t('dailySales.credit'), credit, setCredit)}
      </div>
      {vatRegistered && (
        <TextField
          label={t('dailySales.vat')}
          hint={t('dailySales.vatHint')}
          inputMode="decimal"
          ltr
          placeholder="0"
          value={vat}
          disabled={readOnly}
          onChange={(e) => setVat(clean(e.target.value))}
        />
      )}
      <TextField
        label={t('common.notes')}
        optional
        value={notes}
        maxLength={300}
        disabled={readOnly}
        onChange={(e) => setNotes(e.target.value)}
      />
      <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 font-semibold">
        <span>{t('dailySales.total')}</span>
        <MoneyText value={total} />
      </div>
      {existing && <p className="text-xs text-slate-500">{t('dailySales.clearHint')}</p>}
      {error && <Alert>{error}</Alert>}
      {saved && <Alert tone="success">{saved}</Alert>}
      {!readOnly && (
        <Button type="submit" loading={save.isPending} className="w-full">
          {existing ? t('dailySales.update') : t('dailySales.save')}
        </Button>
      )}
    </form>
  )
}

// ---------------------------------------------------------------------------
// Bills and expenses (/bills)
// ---------------------------------------------------------------------------
const useExpenseCategories = (businessId: string) =>
  useQuery({
    queryKey: ['expense-categories', businessId],
    queryFn: () => accountsService.categories(businessId),
    staleTime: 60_000,
  })

/** Supplier bills and running costs (rent, salaries, utilities) without product lines. */
export function BillsPage() {
  const { t } = useTranslation()
  const errorText = useErrorText()
  const name = useLocalName()
  const qc = useQueryClient()
  const { businessId, can, canWrite } = useBusiness()
  const suppliers = useSuppliers(businessId)
  const categories = useExpenseCategories(businessId)
  const [to, setTo] = useState(todayLocal)
  const [from, setFrom] = useState(() => monthStart(todayLocal()))
  const [adding, setAdding] = useState(false)
  const [showCategories, setShowCategories] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const bills = useQuery({
    queryKey: ['bills', businessId, from, to],
    queryFn: () => accountsService.bills(businessId, from, to),
  })
  const voidBill = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => accountsService.voidBill(id, reason),
    onSuccess: async () => {
      setNotice(t('bills.voided'))
      await qc.invalidateQueries({ queryKey: ['bills', businessId] })
      await qc.invalidateQueries({ queryKey: ['supplier-balances', businessId] })
    },
    onError: (e) => setError(errorText(e)),
  })

  if (!can('purchase.write'))
    return (
      <AppLayout>
        <Alert>{t('errors.forbidden')}</Alert>
      </AppLayout>
    )

  const supplierName = (id: string) => suppliers.data?.find((s) => s.id === id)?.name ?? '—'
  const category = (id: string | null) => categories.data?.find((c) => c.id === id)
  const rows = bills.data ?? []
  const posted = rows.filter((b) => b.status === 'posted')
  const writable = canWrite('purchase.write')

  const askVoid = (b: Bill) => {
    const reason = window.prompt(t('bills.voidPrompt', { number: b.number ?? '' }))
    if (reason === null) return
    if (reason.trim().length < 3) return setError(t('errors.reason_required'))
    setError('')
    setNotice('')
    voidBill.mutate({ id: b.id, reason: reason.trim() })
  }

  return (
    <AppLayout>
      <PageHeader
        title={t('bills.title')}
        actions={
          writable && (
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => setShowCategories(true)}>
                {t('bills.categories')}
              </Button>
              <Button onClick={() => setAdding(true)}>{t('bills.add')}</Button>
            </div>
          )
        }
      />
      <p className="mb-4 text-sm text-slate-600">{t('bills.help')}</p>
      <div className="mb-3">
        <PeriodPicker
          from={from}
          to={to}
          onChange={(f, tt) => {
            setFrom(f || monthStart(tt))
            setTo(tt)
          }}
        />
      </div>
      {notice && (
        <div className="mb-3">
          <Alert tone="success">{notice}</Alert>
        </div>
      )}
      {error && (
        <div className="mb-3">
          <Alert>{error}</Alert>
        </div>
      )}
      {bills.isError ? (
        <Alert>{errorText(bills.error)}</Alert>
      ) : !bills.data ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <EmptyState>{t('bills.empty')}</EmptyState>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>{t('bills.date')}</Th>
              <Th>{t('bills.supplier')}</Th>
              <Th>{t('bills.category')}</Th>
              <Th end>{t('bills.net')}</Th>
              <Th end>{t('bills.vat')}</Th>
              <Th end>{t('bills.total')}</Th>
              <Th>{t('bills.paid')}</Th>
              <Th />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((b) => {
              const c = category(b.category_id)
              const cancelled = b.status === 'cancelled'
              return (
                <tr key={b.id} className={cancelled ? 'text-slate-400 line-through' : undefined}>
                  <Td>
                    <div dir="ltr" className="text-start">
                      {b.invoice_date}
                    </div>
                    {b.number && <Code>{b.number}</Code>}
                  </Td>
                  <Td>
                    <div>{supplierName(b.supplier_id)}</div>
                    {b.supplier_invoice_no && <div className="text-xs text-slate-500">#{b.supplier_invoice_no}</div>}
                  </Td>
                  <Td>
                    <div>{c ? name(c.name_en, c.name_ar) : '—'}</div>
                    {b.description && <div className="text-xs text-slate-500">{b.description}</div>}
                  </Td>
                  <Td end>
                    <MoneyText value={b.subtotal} />
                  </Td>
                  <Td end>
                    <MoneyText value={b.vat_total} />
                  </Td>
                  <Td end className="font-semibold">
                    <MoneyText value={b.grand_total} />
                  </Td>
                  <Td>
                    {cancelled ? (
                      <Badge tone="red">{t('bills.cancelled')}</Badge>
                    ) : b.paid_method ? (
                      <Badge tone="green">{t(`sales.method.${b.paid_method}`)}</Badge>
                    ) : (
                      <Badge tone="amber">{t('bills.unpaid')}</Badge>
                    )}
                  </Td>
                  <Td end>
                    {!cancelled && writable && (
                      <Button variant="secondary" disabled={voidBill.isPending} onClick={() => askVoid(b)}>
                        {t('bills.void')}
                      </Button>
                    )}
                  </Td>
                </tr>
              )
            })}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-slate-300 font-semibold">
              <Td>{t('reports.total')}</Td>
              <Td />
              <Td />
              <Td end>
                <MoneyText value={sum(...posted.map((b) => b.subtotal))} />
              </Td>
              <Td end>
                <MoneyText value={sum(...posted.map((b) => b.vat_total))} />
              </Td>
              <Td end>
                <MoneyText value={sum(...posted.map((b) => b.grand_total))} />
              </Td>
              <Td />
              <Td />
            </tr>
          </tfoot>
        </Table>
      )}
      {adding && (
        <BillModal
          categories={(categories.data ?? []).filter((c) => c.is_active)}
          onClose={() => setAdding(false)}
          onSaved={(number) => {
            setAdding(false)
            setError('')
            setNotice(t('bills.saved', { number }))
          }}
        />
      )}
      {showCategories && <CategoriesModal categories={categories.data ?? []} onClose={() => setShowCategories(false)} />}
    </AppLayout>
  )
}

function CategoryOptions({ categories }: { categories: ExpenseCategory[] }) {
  const { t } = useTranslation()
  const name = useLocalName()
  return (
    <>
      {(['cost_of_sales', 'expense'] as const).map((kind) => (
        <optgroup key={kind} label={t(`bills.kind.${kind}`)}>
          {categories
            .filter((c) => c.kind === kind)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {name(c.name_en, c.name_ar)}
              </option>
            ))}
        </optgroup>
      ))}
    </>
  )
}

function BillModal({
  categories,
  onClose,
  onSaved,
}: {
  categories: ExpenseCategory[]
  onClose: () => void
  onSaved: (number: string) => void
}) {
  const { t } = useTranslation()
  const name = useLocalName()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId } = useBusiness()
  const suppliers = useSuppliers(businessId)
  const branches = useMyBranches()
  const vatRegistered = useBusinessProfile(businessId).data?.vat_registered ?? false
  const [branch, setBranch] = useState('')
  const [supplier, setSupplier] = useState('')
  const [date, setDate] = useState(todayLocal)
  const [invoiceNo, setInvoiceNo] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [description, setDescription] = useState('')
  const [net, setNet] = useState('')
  const [vat, setVat] = useState('')
  const [paid, setPaid] = useState<BillMethod | ''>('')
  const [reference, setReference] = useState('')
  const [key] = useState(() => crypto.randomUUID())
  const [error, setError] = useState('')
  const branchId = branch || branches[0]?.id || ''
  const known = suppliers.data?.find((s) => s.name.trim().toLowerCase() === supplier.trim().toLowerCase())

  const save = useMutation({
    mutationFn: () =>
      accountsService.saveBill({
        business_id: businessId,
        branch_id: branchId,
        ...(known ? { supplier_id: known.id } : { supplier_name: supplier.trim() }),
        invoice_date: date,
        supplier_invoice_no: invoiceNo.trim() || undefined,
        category_id: categoryId,
        description: description.trim() || undefined,
        net: amount(net),
        ...(vatRegistered ? { vat: amount(vat) } : {}),
        idempotency_key: key,
        ...(paid ? { paid: { method: paid, reference: reference.trim() || undefined } } : {}),
      }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ['bills', businessId] })
      await qc.invalidateQueries({ queryKey: ['suppliers', businessId] })
      await qc.invalidateQueries({ queryKey: ['supplier-balances', businessId] })
      await qc.invalidateQueries({ queryKey: ['report', businessId] })
      onSaved(r.number)
    },
    onError: (e) => setError(errorText(e)),
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!supplier.trim()) return setError(t('errors.supplier_required'))
    if (!categoryId) return setError(t('errors.invalid_category'))
    if (!validAmount(net) || !validAmount(vat) || Money.of(sum(net, vat)).isZero()) return setError(t('errors.invalid_amount'))
    if (!branchId) return setError(t('dailySales.noBranch'))
    setError('')
    save.mutate()
  }

  return (
    <Modal open title={t('bills.add')} onClose={onClose}>
      <form className="space-y-3" onSubmit={submit} noValidate>
        <TextField
          label={t('bills.supplier')}
          hint={known || !supplier.trim() ? undefined : t('bills.newSupplier')}
          value={supplier}
          maxLength={160}
          list="bill-suppliers"
          autoFocus
          onChange={(e) => setSupplier(e.target.value)}
        />
        <datalist id="bill-suppliers">
          {(suppliers.data ?? []).map((s) => (
            <option key={s.id} value={s.name} />
          ))}
        </datalist>
        <div className="grid grid-cols-2 gap-3">
          <TextField
            label={t('bills.date')}
            type="date"
            value={date}
            max={todayLocal()}
            onChange={(e) => setDate(e.target.value)}
          />
          <TextField
            label={t('bills.invoiceNo')}
            optional
            ltr
            value={invoiceNo}
            maxLength={60}
            onChange={(e) => setInvoiceNo(e.target.value)}
          />
        </div>
        <SelectField label={t('bills.category')} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
          <option value="">{t('bills.chooseCategory')}</option>
          <CategoryOptions categories={categories} />
        </SelectField>
        <TextField
          label={t('bills.description')}
          optional
          value={description}
          maxLength={300}
          onChange={(e) => setDescription(e.target.value)}
        />
        <div className="grid grid-cols-2 gap-3">
          <TextField
            label={vatRegistered ? t('bills.net') : t('bills.amount')}
            inputMode="decimal"
            ltr
            placeholder="0"
            value={net}
            onChange={(e) => setNet(clean(e.target.value))}
          />
          {vatRegistered && (
            <TextField
              label={t('bills.vat')}
              inputMode="decimal"
              ltr
              placeholder="0"
              value={vat}
              onChange={(e) => setVat(clean(e.target.value))}
            />
          )}
        </div>
        <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 font-semibold">
          <span>{t('bills.total')}</span>
          <MoneyText value={sum(net, vatRegistered ? vat : '')} />
        </div>
        {branches.length > 1 && (
          <SelectField label={t('common.branch')} value={branchId} onChange={(e) => setBranch(e.target.value)}>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {name(b.name_en, b.name_ar)}
              </option>
            ))}
          </SelectField>
        )}
        <SelectField label={t('bills.paidNow')} value={paid} onChange={(e) => setPaid(e.target.value as BillMethod | '')}>
          <option value="">{t('bills.notPaid')}</option>
          {METHODS.map((m) => (
            <option key={m} value={m}>
              {t(`sales.method.${m}`)}
            </option>
          ))}
        </SelectField>
        {paid && paid !== 'cash' && (
          <TextField
            label={t('bills.reference')}
            optional
            ltr
            value={reference}
            maxLength={80}
            onChange={(e) => setReference(e.target.value)}
          />
        )}
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {t('bills.save')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

function CategoriesModal({ categories, onClose }: { categories: ExpenseCategory[]; onClose: () => void }) {
  const { t } = useTranslation()
  const name = useLocalName()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId } = useBusiness()
  const [newName, setNewName] = useState('')
  const [kind, setKind] = useState<CategoryKind>('expense')
  const [error, setError] = useState('')
  const own = categories.filter((c) => c.business_id)
  const builtIn = categories.filter((c) => !c.business_id)

  const save = useMutation({
    mutationFn: (p: { id?: string; name_en: string; kind: CategoryKind; is_active?: boolean }) =>
      accountsService.saveCategory({ business_id: businessId, ...p }),
    onSuccess: async () => {
      setNewName('')
      setError('')
      await qc.invalidateQueries({ queryKey: ['expense-categories', businessId] })
    },
    onError: (e) => setError(errorText(e)),
  })

  return (
    <Modal open title={t('bills.categories')} onClose={onClose}>
      <form
        className="flex flex-wrap items-end gap-2"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          if (!newName.trim()) return setError(t('errors.name_required'))
          save.mutate({ name_en: newName.trim(), kind })
        }}
      >
        <div className="min-w-40 flex-1">
          <TextField label={t('bills.newCategory')} value={newName} maxLength={80} onChange={(e) => setNewName(e.target.value)} />
        </div>
        <div className="min-w-40">
          <SelectField label={t('bills.categoryKind')} value={kind} onChange={(e) => setKind(e.target.value as CategoryKind)}>
            <option value="expense">{t('bills.kind.expense')}</option>
            <option value="cost_of_sales">{t('bills.kind.cost_of_sales')}</option>
          </SelectField>
        </div>
        <Button type="submit" loading={save.isPending}>
          {t('common.add')}
        </Button>
      </form>
      {error && <Alert>{error}</Alert>}
      {own.length > 0 && (
        <ul className="divide-y divide-slate-100 rounded-lg ring-1 ring-slate-200">
          {own.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-2 px-3 py-1">
              <span className={c.is_active ? '' : 'text-slate-400 line-through'}>
                {name(c.name_en, c.name_ar)} <span className="text-xs text-slate-500">· {t(`bills.kind.${c.kind}`)}</span>
              </span>
              <Button
                variant="secondary"
                disabled={save.isPending}
                onClick={() => save.mutate({ id: c.id, name_en: c.name_en, kind: c.kind, is_active: !c.is_active })}
              >
                {c.is_active ? t('bills.hideCategory') : t('bills.showCategory')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-slate-500">
        {t('bills.builtIn')}: {builtIn.map((c) => name(c.name_en, c.name_ar)).join(', ')}
      </p>
      <div className="flex justify-end">
        <Button variant="secondary" onClick={onClose}>
          {t('common.close')}
        </Button>
      </div>
    </Modal>
  )
}
