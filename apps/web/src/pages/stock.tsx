import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { refreshStock, useBranches, useBusiness, useLocalName } from '../app/business'
import { AppLayout } from '../app/layouts'
import { useDebounced, useErrorText } from '../components/hooks'
import { ProductPicker, type PickedItem } from '../components/ProductPicker'
import {
  Alert,
  Badge,
  Button,
  Card,
  Code,
  EmptyState,
  MoneyText,
  PageHeader,
  Pagination,
  QtyText,
  SelectField,
  Spinner,
  SubNav,
  Table,
  Td,
  TextField,
  Th,
} from '../components/ui'
import { inventoryService, catalogService, type Movement, type StockFilter } from '../data/api/catalog'
import { parseDecimal } from '../domain/lines'
import { Money } from '../domain/money'
import { movementLink } from '../lib/movementLink'
import { formatDate } from '../i18n/format'
import type { Language } from '../i18n'

const PAGE = 100

function StockNav() {
  const { t } = useTranslation()
  const { can } = useBusiness()
  const items = [{ to: '/stock', label: t('stock.onHandTab'), end: true }]
  if (can('inventory.adjust')) items.push({ to: '/stock/adjust', label: t('stock.adjust'), end: false })
  return <SubNav items={items} />
}

function Stat({ label, children, tone }: { label: string; children: ReactNode; tone?: 'red' | 'amber' }) {
  return (
    <Card className="p-4">
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className={`mt-1 text-xl font-bold ${tone === 'red' ? 'text-red-700' : tone === 'amber' ? 'text-amber-700' : ''}`}>
        {children}
      </p>
    </Card>
  )
}

// ---------------------------------------------------------------------------
// Stock on hand
// ---------------------------------------------------------------------------
export function StockPage() {
  const { t } = useTranslation()
  const name = useLocalName()
  const { businessId, can } = useBusiness()
  const branches = useBranches(businessId)
  const [branchId, setBranchId] = useState('')
  const [filter, setFilter] = useState<StockFilter>('all')
  const [query, setQuery] = useState('')
  const [offset, setOffset] = useState(0)
  const q = useDebounced(query.trim())
  const showCosts = can('report.inventory')

  const report = useQuery({
    queryKey: ['stock', businessId, branchId, filter, q, offset],
    queryFn: () => inventoryService.stockReport(businessId, { branchId, filter, query: q, limit: PAGE, offset }),
    placeholderData: (prev) => prev,
  })
  const valuation = useQuery({
    queryKey: ['valuation', businessId, branchId],
    queryFn: () => inventoryService.valuation(businessId, branchId),
    enabled: showCosts,
  })

  return (
    <AppLayout>
      <PageHeader title={t('stock.title')} />
      <StockNav />
      {showCosts && valuation.data && (
        <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
          <Stat label={t('stock.itemsInStock')}>
            <QtyText value={String(valuation.data.items_in_stock)} />
          </Stat>
          <Stat label={t('stock.totalValue')}>
            <MoneyText value={valuation.data.total_value} />
          </Stat>
          <Stat label={t('stock.lowCount')} tone={valuation.data.low_count ? 'amber' : undefined}>
            <QtyText value={String(valuation.data.low_count)} />
          </Stat>
          <Stat label={t('stock.negativeCount')} tone={valuation.data.negative_count ? 'red' : undefined}>
            <QtyText value={String(valuation.data.negative_count)} />
          </Stat>
          <Stat label={t('stock.discrepancies')} tone={valuation.data.open_discrepancies ? 'red' : undefined}>
            <QtyText value={String(valuation.data.open_discrepancies)} />
          </Stat>
        </div>
      )}
      <div className="mb-4 grid gap-3 sm:grid-cols-[2fr_1fr_1fr]">
        <TextField
          label={t('common.search')}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setOffset(0)
          }}
        />
        <SelectField
          label={t('common.branch')}
          value={branchId}
          onChange={(e) => {
            setBranchId(e.target.value)
            setOffset(0)
          }}
        >
          <option value="">{t('stock.allBranches')}</option>
          {branches.data?.map((b) => (
            <option key={b.id} value={b.id}>
              {name(b.name_en, b.name_ar)}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={t('stock.show')}
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value as StockFilter)
            setOffset(0)
          }}
        >
          {(['all', 'low', 'out', 'negative'] as const).map((f) => (
            <option key={f} value={f}>
              {t(`stock.filter.${f}`)}
            </option>
          ))}
        </SelectField>
      </div>

      {report.isPending ? (
        <Spinner />
      ) : report.data && report.data.items.length === 0 ? (
        <EmptyState>{t('stock.empty')}</EmptyState>
      ) : (
        <>
          <Table>
            <thead className="bg-slate-50">
              <tr>
                <Th>{t('common.name')}</Th>
                <Th>{t('products.sku')}</Th>
                <Th end>{t('products.onHand')}</Th>
                <Th end>{t('products.minStock')}</Th>
                {showCosts && <Th end>{t('stock.value')}</Th>}
                {showCosts && <Th />}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {report.data?.items.map((r) => {
                const qty = Money.of(r.on_hand)
                return (
                  <tr key={`${r.product_id}-${r.variant_id}`}>
                    <Td>
                      <Link to={`/products/${r.product_id}`} className="font-medium text-brand-800 hover:underline">
                        {name(r.name_en, r.name_ar)}
                      </Link>
                      {r.variant_name_en && (
                        <span className="text-slate-500"> – {name(r.variant_name_en, r.variant_name_ar)}</span>
                      )}
                    </Td>
                    <Td>
                      <Code>{r.sku}</Code>
                    </Td>
                    <Td end>
                      <span className="inline-flex items-center gap-2">
                        {qty.isNegative() ? (
                          <Badge tone="red">{t('stock.filter.negative')}</Badge>
                        ) : qty.isZero() ? (
                          <Badge tone="amber">{t('stock.filter.out')}</Badge>
                        ) : (
                          qty.compare(r.min_stock) <= 0 && <Badge tone="amber">{t('stock.filter.low')}</Badge>
                        )}
                        <QtyText value={r.on_hand} />
                      </span>
                    </Td>
                    <Td end>
                      <QtyText value={r.min_stock} />
                    </Td>
                    {showCosts && (
                      <Td end>
                        <MoneyText value={r.value} />
                      </Td>
                    )}
                    {showCosts && (
                      <Td end>
                        <Link
                          to={`/stock/movements/${r.product_id}${r.variant_id ? `?variant=${r.variant_id}` : ''}`}
                          className="text-sm font-semibold text-brand-700 hover:underline"
                        >
                          {t('stock.movements')}
                        </Link>
                      </Td>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </Table>
          <Pagination offset={offset} limit={PAGE} total={report.data?.total ?? 0} onChange={setOffset} />
        </>
      )}
    </AppLayout>
  )
}

// ---------------------------------------------------------------------------
// Stock adjustment
// ---------------------------------------------------------------------------
const REASONS = ['opening', 'count', 'found', 'damaged', 'expired', 'lost', 'correction', 'other'] as const
type Reason = (typeof REASONS)[number]
const REDUCING: Reason[] = ['damaged', 'expired', 'lost']
const ADDING: Reason[] = ['opening', 'found']

interface AdjLine extends PickedItem {
  key: string
  qty: string
  cost: string
}

export function AdjustmentPage() {
  const { t } = useTranslation()
  const name = useLocalName()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId, canWrite } = useBusiness()
  const branches = useBranches(businessId)
  const [branchId, setBranchId] = useState('')
  const [reason, setReason] = useState<Reason>('count')
  const [notes, setNotes] = useState('')
  const [lines, setLines] = useState<AdjLine[]>([])
  const [key, setKey] = useState(() => crypto.randomUUID())
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const branch = branchId || branches.data?.[0]?.id || ''
  const countMode = reason === 'count'
  const signed = reason === 'correction' || reason === 'other'

  const post = useMutation({
    mutationFn: () =>
      inventoryService.postAdjustment({
        business_id: businessId,
        branch_id: branch,
        reason_code: reason,
        notes,
        idempotency_key: key,
        lines: lines.map((l) => {
          const qty = parseDecimal(l.qty, 3, { allowNegative: signed })!
          return countMode
            ? { product_id: l.product_id, variant_id: l.variant_id, mode: 'count' as const, counted_qty: qty }
            : {
                product_id: l.product_id,
                variant_id: l.variant_id,
                mode: 'delta' as const,
                quantity: REDUCING.includes(reason) ? `-${qty}` : qty,
                unit_cost: l.cost ? parseDecimal(l.cost, 4) : null,
              }
        }),
      }),
    onSuccess: async () => {
      setDone(t('stock.adjustmentPosted'))
      setLines([])
      setNotes('')
      setKey(crypto.randomUUID()) // next document gets a fresh idempotency key
      await refreshStock(qc, businessId)
    },
    onError: (e) => setError(errorText(e)),
  })

  const invalid = lines.some((l) => {
    const q = parseDecimal(l.qty, 3, { allowNegative: signed })
    if (q === null || (!countMode && Money.of(q).isZero())) return true
    return Boolean(l.cost) && parseDecimal(l.cost, 4) === null
  })

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    setError('')
    setDone('')
    if (lines.length === 0) return setError(t('errors.lines_required'))
    if (invalid) return setError(t('errors.invalid_number'))
    post.mutate()
  }

  if (!canWrite('inventory.adjust')) {
    return (
      <AppLayout>
        <Alert>{t('errors.forbidden')}</Alert>
      </AppLayout>
    )
  }

  return (
    <AppLayout>
      <PageHeader title={t('stock.adjustmentTitle')} />
      <StockNav />
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <Card className="grid gap-4 sm:grid-cols-3">
          <SelectField label={t('common.branch')} value={branch} onChange={(e) => setBranchId(e.target.value)}>
            {branches.data?.map((b) => (
              <option key={b.id} value={b.id}>
                {name(b.name_en, b.name_ar)}
              </option>
            ))}
          </SelectField>
          <SelectField
            label={t('common.reason')}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value as Reason)
              setDone('')
            }}
          >
            {REASONS.map((r) => (
              <option key={r} value={r}>
                {t(`stock.reasons.${r}`)}
              </option>
            ))}
          </SelectField>
          <TextField label={t('common.notes')} value={notes} onChange={(e) => setNotes(e.target.value)} optional />
          <p className="text-sm text-slate-600 sm:col-span-3">{t(`stock.reasonHelp.${reason}`)}</p>
        </Card>

        <Card className="space-y-3">
          <ProductPicker
            businessId={businessId}
            stockOnly
            onPick={(p) =>
              setLines((ls) =>
                ls.some((l) => l.product_id === p.product_id && l.variant_id === p.variant_id)
                  ? ls
                  : [...ls, { ...p, key: crypto.randomUUID(), qty: '', cost: '' }],
              )
            }
          />
          {lines.length === 0 ? (
            <EmptyState>{t('stock.addItemsHint')}</EmptyState>
          ) : (
            <Table>
              <thead className="bg-slate-50">
                <tr>
                  <Th>{t('common.item')}</Th>
                  <Th end>{countMode ? t('stock.counted') : signed ? t('stock.change') : t('common.quantity')}</Th>
                  {(ADDING.includes(reason) || signed) && <Th end>{t('stock.unitCost')}</Th>}
                  <Th />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {lines.map((l) => (
                  <tr key={l.key}>
                    <Td>
                      <div>{l.label}</div>
                      <Code>{l.sku}</Code>
                    </Td>
                    <Td end>
                      <input
                        aria-label={t('common.quantity')}
                        inputMode="decimal"
                        dir="ltr"
                        className="min-h-11 w-28 rounded-lg border border-slate-300 px-2 text-end"
                        value={l.qty}
                        onChange={(e) => setLines((ls) => ls.map((x) => (x.key === l.key ? { ...x, qty: e.target.value } : x)))}
                      />
                    </Td>
                    {(ADDING.includes(reason) || signed) && (
                      <Td end>
                        <input
                          aria-label={t('stock.unitCost')}
                          inputMode="decimal"
                          dir="ltr"
                          placeholder={l.purchase_price ?? ''}
                          className="min-h-11 w-28 rounded-lg border border-slate-300 px-2 text-end"
                          value={l.cost}
                          onChange={(e) =>
                            setLines((ls) => ls.map((x) => (x.key === l.key ? { ...x, cost: e.target.value } : x)))
                          }
                        />
                      </Td>
                    )}
                    <Td end>
                      <Button type="button" variant="ghost" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>
                        {t('common.remove')}
                      </Button>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>

        {error && <Alert>{error}</Alert>}
        {done && <Alert tone="success">{done}</Alert>}
        <div className="flex justify-end">
          <Button type="submit" loading={post.isPending} disabled={lines.length === 0}>
            {t('stock.post')}
          </Button>
        </div>
      </form>
    </AppLayout>
  )
}

// ---------------------------------------------------------------------------
// Movement history for one item
// ---------------------------------------------------------------------------
export function MovementsPage() {
  const { productId } = useParams()
  const [params, setParams] = useSearchParams()
  const { t, i18n } = useTranslation()
  const name = useLocalName()
  const { businessId } = useBusiness()
  const branches = useBranches(businessId)
  const [branchId, setBranchId] = useState('')
  const [offset, setOffset] = useState(0)
  const variantId = params.get('variant')
  const product = useQuery({ queryKey: ['product', productId], queryFn: () => catalogService.get(productId!) })
  const effectiveVariant = variantId ?? (product.data?.has_variants ? product.data.variants[0]?.id : null) ?? null
  const moves = useQuery({
    queryKey: ['movements', productId, effectiveVariant, branchId, offset],
    queryFn: () => inventoryService.movements(productId!, effectiveVariant, branchId, offset),
    enabled: product.isSuccess,
  })
  const branchName = (id: string) => {
    const b = branches.data?.find((x) => x.id === id)
    return b ? name(b.name_en, b.name_ar) : ''
  }
  // The running balance is per branch: show it only when a single branch is in view.
  const singleBranch = Boolean(branchId) || branches.data?.length === 1
  const errorText = useErrorText()

  if (product.isPending) return <Spinner />
  if (product.isError)
    return (
      <AppLayout>
        <Alert>{errorText(product.error)}</Alert>
      </AppLayout>
    )
  const p = product.data

  return (
    <AppLayout>
      <PageHeader title={`${t('stock.movements')} · ${name(p.name_en, p.name_ar)}`} />
      <div className="mb-4 grid gap-3 sm:grid-cols-2">
        {p.has_variants && (
          <SelectField
            label={t('products.variants')}
            value={effectiveVariant ?? ''}
            onChange={(e) => {
              setParams({ variant: e.target.value })
              setOffset(0)
            }}
          >
            {p.variants.map((v) => (
              <option key={v.id} value={v.id}>
                {name(v.name_en, v.name_ar ?? null)} ({v.sku})
              </option>
            ))}
          </SelectField>
        )}
        <SelectField
          label={t('common.branch')}
          value={branchId}
          onChange={(e) => {
            setBranchId(e.target.value)
            setOffset(0)
          }}
        >
          <option value="">{t('stock.allBranches')}</option>
          {branches.data?.map((b) => (
            <option key={b.id} value={b.id}>
              {name(b.name_en, b.name_ar)}
            </option>
          ))}
        </SelectField>
      </div>
      {moves.isError && <Alert>{errorText(moves.error)}</Alert>}
      {moves.isPending ? (
        <Spinner />
      ) : moves.data && moves.data.items.length === 0 ? (
        <EmptyState>{t('stock.noMovements')}</EmptyState>
      ) : (
        <>
          <Table>
            <thead className="bg-slate-50">
              <tr>
                <Th>{t('common.date')}</Th>
                <Th>{t('stock.type')}</Th>
                <Th>{t('stock.reference')}</Th>
                <Th>{t('stock.by')}</Th>
                {!branchId && <Th>{t('common.branch')}</Th>}
                <Th end>{t('common.quantity')}</Th>
                {singleBranch && <Th end>{t('stock.balanceAfter')}</Th>}
                <Th end>{t('stock.unitCost')}</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {moves.data?.items.map((m) => (
                <tr key={m.id}>
                  <Td>{formatDate(m.at, i18n.language as Language)}</Td>
                  <Td>
                    {t(`stock.types.${m.type}`, { defaultValue: m.type })}
                    {m.reason && <div className="text-xs text-slate-500">{m.reason}</div>}
                  </Td>
                  <Td>
                    <MovementRef m={m} />
                  </Td>
                  <Td>{m.user_name ?? <span className="text-slate-400">—</span>}</Td>
                  {!branchId && <Td>{branchName(m.branch_id)}</Td>}
                  <Td end>
                    <span className={Money.of(m.quantity).isNegative() ? 'text-red-700' : 'text-emerald-700'}>
                      <QtyText value={m.quantity} />
                    </span>
                  </Td>
                  {singleBranch && (
                    <Td end>
                      <QtyText value={m.balance_after} />
                    </Td>
                  )}
                  <Td end>
                    <MoneyText value={m.unit_cost} decimals={3} />
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pagination offset={offset} limit={100} total={moves.data?.total ?? 0} onChange={setOffset} />
        </>
      )}
    </AppLayout>
  )
}

/** The document number, linked to its page (sale, purchase) when there is one. */
function MovementRef({ m }: { m: Movement }) {
  const label = m.ref_number ?? null
  const to = movementLink(m)
  if (!label) return <span className="text-slate-400">—</span>
  if (!to) return <Code>{label}</Code>
  return (
    <Link to={to} className="font-medium text-brand-700 hover:underline">
      <Code>{label}</Code>
    </Link>
  )
}
