import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { useBranches, useBusiness, useLocalName } from '../app/business'
import { AppLayout } from '../app/layouts'
import { useErrorText } from '../components/hooks'
import { Alert, Badge, Button, Card, Code, MoneyText, PageHeader, QtyText, SelectField, Spinner } from '../components/ui'
import { salesService, type OwnerDashboard } from '../data/api/sales'
import { Money } from '../domain/money'
import { barHeight, maxAmount, percentChange, shiftDate } from '../domain/overview'
import { formatDate, formatNumber } from '../i18n/format'
import type { Language } from '../i18n'

/**
 * Owner "lite" dashboard: the business day at a glance, built for a phone.
 * Read-only; refreshes every minute while open.
 */

const todayLocal = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Muscat' }).format(new Date())

export function OverviewPage() {
  const { t, i18n } = useTranslation()
  const lang = i18n.language as Language
  const errorText = useErrorText()
  const { businessId } = useBusiness()
  const localName = useLocalName()
  const [today] = useState(todayLocal)
  const [date, setDate] = useState(today)
  const [branch, setBranch] = useState('')
  const branches = useBranches(businessId)
  const activeBranches = (branches.data ?? []).filter((b) => b.is_active)

  const q = useQuery({
    queryKey: ['owner-dashboard', businessId, date, branch],
    queryFn: () => salesService.ownerDashboard(businessId, date, branch || undefined),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  })
  const d = q.data

  return (
    <AppLayout>
      <PageHeader title={t('overview.title')} />
      <Card className="mb-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={() => setDate(shiftDate(date, -1))} aria-label={t('overview.previousDay')}>
              <span aria-hidden className="rtl:rotate-180 inline-block">
                ‹
              </span>
            </Button>
            <div className="min-w-36 text-center">
              <div className="font-semibold">{date === today ? t('overview.today') : formatDate(`${date}T12:00:00Z`, lang)}</div>
              {date === today && <div className="text-xs text-slate-500">{formatDate(`${date}T12:00:00Z`, lang)}</div>}
            </div>
            <Button
              variant="secondary"
              onClick={() => setDate(shiftDate(date, 1))}
              disabled={date >= today}
              aria-label={t('overview.nextDay')}
            >
              <span aria-hidden className="rtl:rotate-180 inline-block">
                ›
              </span>
            </Button>
            {date !== today && (
              <Button variant="ghost" onClick={() => setDate(today)}>
                {t('overview.backToToday')}
              </Button>
            )}
          </div>
          {activeBranches.length > 1 && (
            <div className="min-w-48">
              <SelectField label={t('overview.branch')} value={branch} onChange={(e) => setBranch(e.target.value)}>
                <option value="">{t('overview.allBranches')}</option>
                {activeBranches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {localName(b.name_en, b.name_ar)}
                  </option>
                ))}
              </SelectField>
            </div>
          )}
          {q.isFetching && !q.isPending && <span className="text-xs text-slate-500">{t('overview.refreshing')}</span>}
        </div>
      </Card>

      {q.isError && <Alert>{errorText(q.error)}</Alert>}
      {q.isPending ? <Spinner /> : d && <Overview d={d} onPickDay={setDate} />}
    </AppLayout>
  )
}

function Overview({ d, onPickDay }: { d: OwnerDashboard; onPickDay: (date: string) => void }) {
  const { t, i18n } = useTranslation()
  const lang = i18n.language as Language
  const localName = useLocalName()
  const change = percentChange(d.today.net_sales, d.previous.net_sales)
  const methods = (['cash', 'card', 'bank_transfer'] as const).filter((m) => d.payments[m])

  return (
    <div className="space-y-4">
      {/* Headline */}
      <Card>
        <div className="text-sm text-slate-500">{t('sales.netSales')}</div>
        <div className="mt-1 text-3xl font-bold">
          <MoneyText value={d.today.net_sales} />
        </div>
        <div className="mt-1 text-sm text-slate-600">
          {change === null ? (
            t('overview.noComparison')
          ) : (
            <span>
              <span aria-hidden>{change > 0 ? '▲ ' : change < 0 ? '▼ ' : ''}</span>
              {t('overview.vsPrevious', { change: `${change > 0 ? '+' : ''}${formatNumber(change, lang)}%` })}
            </span>
          )}
        </div>
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Tile label={t('sales.invoices')} value={formatNumber(d.today.invoices, lang)} />
          <Tile label={t('overview.averageSale')} money={d.today.average_sale} />
          <Tile label={t('sales.vatTotal')} money={d.today.vat_total} />
          <Tile label={t('overview.discounts')} money={d.today.discount_total} />
        </div>
      </Card>

      {/* Last 7 days */}
      <Card>
        <h2 className="mb-3 font-semibold">{t('overview.last7Days')}</h2>
        <WeekChart week={d.week} selected={d.date} onPick={onPickDay} />
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        {/* Payments */}
        <Card>
          <h2 className="mb-2 font-semibold">{t('sales.byMethod')}</h2>
          {methods.length === 0 && d.today.on_credit === '0.000' ? (
            <p className="text-sm text-slate-500">{t('overview.noSales')}</p>
          ) : (
            <dl className="divide-y divide-slate-100 text-sm">
              {methods.map((m) => (
                <Row key={m} label={t(`sales.method.${m}`)}>
                  <MoneyText value={d.payments[m]} />
                </Row>
              ))}
              {d.today.on_credit !== '0.000' && (
                <Row label={t('sales.outstanding')}>
                  <MoneyText value={d.today.on_credit} />
                </Row>
              )}
            </dl>
          )}
        </Card>

        {/* Drawers */}
        <Card>
          <h2 className="mb-2 font-semibold">{t('overview.drawers')}</h2>
          {d.drawers.length === 0 ? (
            <p className="text-sm text-slate-500">{t('overview.noDrawers')}</p>
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {d.drawers.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div>
                    <div className="font-medium">{s.opened_by_name || '—'}</div>
                    <Badge tone={s.closed_at ? 'slate' : 'green'}>
                      {s.closed_at ? t('overview.closed') : t('overview.open')}
                    </Badge>
                  </div>
                  <div className="text-end">
                    <div>
                      <span className="text-slate-500">{t('overview.expectedCash')} </span>
                      <MoneyText value={s.expected_cash} />
                    </div>
                    {s.variance !== null && s.variance !== '0.000' && (
                      <div className={Money.of(s.variance).isNegative() ? 'text-red-700' : 'text-amber-700'}>
                        {t('overview.variance')} <MoneyText value={s.variance} />
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* Low stock */}
        {d.low_stock && (
          <Card>
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 className="font-semibold">{t('overview.lowStock')}</h2>
              <Link to="/stock" className="text-sm text-brand-700 hover:underline">
                {t('overview.viewAll')}
              </Link>
            </div>
            {d.low_stock.count === 0 ? (
              <p className="text-sm text-slate-500">{t('overview.stockOk')}</p>
            ) : (
              <>
                <p className="mb-2 text-sm text-slate-600">
                  {t('overview.lowStockCount', { n: formatNumber(d.low_stock.count, lang) })}
                  {d.low_stock.out_of_stock > 0 &&
                    ` · ${t('overview.outOfStock', { n: formatNumber(d.low_stock.out_of_stock, lang) })}`}
                </p>
                <ul className="divide-y divide-slate-100 text-sm">
                  {d.low_stock.items.map((i) => (
                    <li key={`${i.product_id}:${i.variant_id ?? ''}`} className="flex justify-between gap-2 py-2">
                      <span>
                        {localName(i.name_en, i.name_ar)}
                        {i.variant_name_en && (
                          <span className="text-slate-500"> · {localName(i.variant_name_en, i.variant_name_ar)}</span>
                        )}
                      </span>
                      <span className={Money.of(i.on_hand).compare(0) <= 0 ? 'text-red-700' : 'text-amber-700'}>
                        <QtyText value={i.on_hand} /> / <QtyText value={i.min_stock} />
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Card>
        )}

        {/* Customer credit */}
        <Card>
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="font-semibold">{t('overview.credit')}</h2>
            <span className="font-semibold">
              <MoneyText value={d.credit.outstanding} />
            </span>
          </div>
          {d.credit.top.length === 0 ? (
            <p className="text-sm text-slate-500">{t('overview.noCredit')}</p>
          ) : (
            <dl className="divide-y divide-slate-100 text-sm">
              {d.credit.top.map((c) => (
                <Row key={c.customer_id} label={c.name}>
                  <MoneyText value={c.balance} />
                </Row>
              ))}
            </dl>
          )}
        </Card>

        {/* Voids */}
        <Card>
          <h2 className="mb-2 font-semibold">{t('overview.voids')}</h2>
          {d.voids.length === 0 ? (
            <p className="text-sm text-slate-500">{t('overview.noVoids')}</p>
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {d.voids.map((v) => (
                <li key={v.id} className="py-2">
                  <div className="flex justify-between gap-2">
                    <Link to={`/sales/${v.id}`} className="text-brand-700 hover:underline">
                      <Code>{v.invoice_number}</Code>
                    </Link>
                    <MoneyText value={v.amount} />
                  </div>
                  <div className="text-slate-500">{[v.cashier_name, v.reason].filter(Boolean).join(' · ')}</div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  )
}

function Tile({ label, value, money }: { label: string; value?: string; money?: string }) {
  return (
    <div className="rounded-xl bg-slate-50 p-3">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="mt-1 text-lg font-semibold">{money !== undefined ? <MoneyText value={money} /> : value}</div>
    </div>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-2 py-2">
      <dt className="text-slate-600">{label}</dt>
      <dd className="font-medium">{children}</dd>
    </div>
  )
}

/**
 * One series, seven bars: a single brand colour, no legend, value on hover/focus,
 * and a visually hidden list as the table view. Tap a bar to open that day.
 */
function WeekChart({
  week,
  selected,
  onPick,
}: {
  week: OwnerDashboard['week']
  selected: string
  onPick: (date: string) => void
}) {
  const { t, i18n } = useTranslation()
  const lang = i18n.language as Language
  const max = maxAmount(week.map((w) => w.total))
  const dayName = (date: string) =>
    new Intl.DateTimeFormat(lang === 'ar' ? 'ar-OM' : 'en-OM', { weekday: 'short', timeZone: 'UTC' }).format(
      new Date(`${date}T00:00:00Z`),
    )
  const height = (total: string) => barHeight(total, max)

  return (
    <div>
      <div className="flex h-40 items-end gap-0.5 border-b border-slate-200" role="presentation">
        {week.map((w) => {
          const label = `${formatDate(`${w.date}T12:00:00Z`, lang)}: ${w.total} OMR, ${t('overview.invoiceCount', {
            n: formatNumber(w.invoices, lang),
          })}`
          return (
            <button
              key={w.date}
              type="button"
              onClick={() => onPick(w.date)}
              title={label}
              aria-label={label}
              aria-pressed={w.date === selected}
              className="group relative flex h-full flex-1 items-end justify-center focus:outline-none"
            >
              <span
                className={`block w-full max-w-10 rounded-t ${
                  w.date === selected ? 'bg-brand-700' : 'bg-brand-600 opacity-60 group-hover:opacity-100'
                } group-focus-visible:ring-2 group-focus-visible:ring-brand-700`}
                style={{ height: `${height(w.total)}%` }}
              />
            </button>
          )
        })}
      </div>
      <div className="mt-1 flex gap-0.5 text-center text-xs text-slate-500">
        {week.map((w) => (
          <div key={w.date} className={`flex-1 ${w.date === selected ? 'font-semibold text-slate-800' : ''}`}>
            {dayName(w.date)}
          </div>
        ))}
      </div>
      <ul className="sr-only">
        {week.map((w) => (
          <li key={w.date}>
            {formatDate(`${w.date}T12:00:00Z`, lang)}: <MoneyText value={w.total} />,{' '}
            {t('overview.invoiceCount', { n: formatNumber(w.invoices, lang) })}
          </li>
        ))}
      </ul>
    </div>
  )
}
