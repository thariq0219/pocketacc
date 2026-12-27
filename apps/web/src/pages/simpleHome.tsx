import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { useBusiness, useSuppliers } from '../app/business'
import { Card, MoneyText, Spinner } from '../components/ui'
import { accountsService } from '../data/api/accounts'
import { purchasingService } from '../data/api/purchasing'
import { reportService, type ProfitAndLoss } from '../data/api/reports'
import { Money } from '../domain/money'
import { addDays, monthStart, todayLocal } from '../lib/localDate'

/**
 * Home for Simple accounts: the two things done every day (today's sales, a bill) as big buttons,
 * which of the last 7 days still have no sales entered, this month in four figures, and the latest bills.
 */
export function SimpleHome() {
  const { t, i18n } = useTranslation()
  const { businessId, can, canWrite } = useBusiness()
  const today = todayLocal()
  const week = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6))
  const from = monthStart(today)
  const canDays = can('sale.daily_totals')
  const canBills = can('purchase.write')
  const canMoney = can('report.financial')

  const days = useQuery({
    queryKey: ['daily-sales', businessId, 'home', week[0], today],
    queryFn: () => accountsService.dailySales(businessId, week[0], today),
    enabled: canDays,
  })
  const bills = useQuery({
    queryKey: ['bills', businessId, from, today],
    queryFn: () => accountsService.bills(businessId, from, today),
    enabled: canBills,
  })
  const pl = useQuery({
    queryKey: ['report', businessId, 'profit_and_loss', from, today, ''],
    queryFn: () => reportService.run(businessId, 'profit_and_loss', from, today),
    enabled: canMoney,
  })
  const balances = useQuery({
    queryKey: ['supplier-balances', businessId],
    queryFn: () => purchasingService.balances(businessId),
    enabled: canBills,
  })
  const suppliers = useSuppliers(businessId)

  // Several branches can enter the same day: add them up.
  const byDay = new Map<string, Money>()
  for (const d of days.data ?? []) byDay.set(d.business_date, (byDay.get(d.business_date) ?? Money.zero()).plus(d.total))
  const todayTotal = byDay.get(today)
  const missing = week.filter((d) => !byDay.has(d)).length
  const summary = pl.data?.summary as ProfitAndLoss | undefined
  const owed = (balances.data ?? []).reduce(
    (s, b) => (!Money.of(b.balance).isNegative() && !Money.of(b.balance).isZero() ? s.plus(b.balance) : s),
    Money.zero(),
  )
  const unpaid = (bills.data ?? []).filter((b) => b.status === 'posted' && !b.paid_method).length
  const recent = (bills.data ?? []).filter((b) => b.status === 'posted').slice(0, 5)
  const supplierName = (id: string) => {
    const s = suppliers.data?.find((x) => x.id === id)
    return s?.is_system ? t('bills.paidDirectly') : (s?.name ?? '—')
  }
  const weekday = new Intl.DateTimeFormat(i18n.language === 'ar' ? 'ar-OM' : 'en-GB', { weekday: 'short', timeZone: 'UTC' })
  const dayNum = (d: string) => Number(d.slice(8))

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        {canDays && (
          <Link
            to={`/daily-sales?date=${today}`}
            className="flex min-h-24 flex-col justify-center rounded-xl bg-brand-700 px-5 py-4 text-on-brand hover:bg-brand-800"
          >
            <span className="text-lg font-bold">{t('home.todaySales')}</span>
            <span className="text-sm opacity-90">
              {days.isPending ? (
                '…'
              ) : todayTotal ? (
                <>
                  {t('home.entered')} · <MoneyText value={todayTotal.toString()} />
                </>
              ) : canWrite('sale.daily_totals') ? (
                t('home.notEntered')
              ) : (
                t('home.notEnteredYet')
              )}
            </span>
          </Link>
        )}
        {canBills && canWrite('purchase.write') && (
          <Link
            to="/bills?add=1"
            className="flex min-h-24 flex-col justify-center rounded-xl bg-white px-5 py-4 ring-2 ring-brand-700 hover:bg-brand-50"
          >
            <span className="text-lg font-bold text-brand-800">{t('home.addBill')}</span>
            <span className="text-sm text-slate-600">{t('home.addBillHint')}</span>
          </Link>
        )}
      </div>

      {canDays && (
        <Card>
          <div className="mb-3 flex items-baseline justify-between gap-2">
            <h2 className="font-semibold">{t('home.lastWeek')}</h2>
            {days.data && (
              <span className={`text-sm ${missing ? 'font-semibold text-amber-700' : 'text-slate-500'}`}>
                {missing ? t('home.missingDays', { count: missing }) : t('home.allEntered')}
              </span>
            )}
          </div>
          {!days.data ? (
            <Spinner />
          ) : (
            <ol className="grid grid-cols-7 gap-1">
              {week.map((d) => {
                const done = byDay.has(d)
                return (
                  <li key={d}>
                    <Link
                      to={`/daily-sales?date=${d}`}
                      aria-label={`${d}: ${done ? t('home.entered') : t('home.notEnteredYet')}`}
                      className={`flex min-h-14 flex-col items-center justify-center rounded-lg text-xs font-medium ring-1 ${
                        done ? 'bg-green-50 text-green-800 ring-green-200' : 'bg-amber-50 text-amber-800 ring-amber-300'
                      } ${d === today ? 'outline outline-2 outline-offset-1 outline-brand-600' : ''}`}
                    >
                      <span>{weekday.format(new Date(`${d}T00:00:00Z`))}</span>
                      <span className="text-base font-bold">{dayNum(d)}</span>
                      <span aria-hidden>{done ? '✓' : '•'}</span>
                    </Link>
                  </li>
                )
              })}
            </ol>
          )}
        </Card>
      )}

      {(canMoney || canBills) && (
        <Card>
          <h2 className="mb-3 font-semibold">{t('home.thisMonth')}</h2>
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {canMoney && (
              <>
                <Figure label={t('home.sales')} value={summary?.sales} />
                <Figure
                  label={t('home.costs')}
                  value={summary ? Money.of(summary.cost_of_sales).plus(summary.expenses_total).toString() : undefined}
                />
                <Figure label={t('home.profit')} value={summary?.net_profit} strong />
              </>
            )}
            {canBills && (
              <Figure
                label={t('home.owed')}
                value={balances.data ? owed.toString() : undefined}
                note={unpaid ? t('home.unpaidBills', { count: unpaid }) : undefined}
              />
            )}
          </dl>
          {canMoney && (
            <Link to="/reports" className="mt-3 inline-block min-h-11 content-center text-sm font-semibold text-brand-700">
              {t('home.openReports')}
            </Link>
          )}
        </Card>
      )}

      {canBills && (
        <Card>
          <div className="mb-2 flex items-baseline justify-between">
            <h2 className="font-semibold">{t('home.recentBills')}</h2>
            <Link to="/bills" className="min-h-11 content-center text-sm font-semibold text-brand-700">
              {t('home.allBills')}
            </Link>
          </div>
          {!bills.data ? (
            <Spinner />
          ) : recent.length === 0 ? (
            <p className="text-sm text-slate-500">{t('home.noBills')}</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {recent.map((b) => (
                <li key={b.id} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{supplierName(b.supplier_id)}</div>
                    <div className="text-xs text-slate-500" dir="ltr">
                      {b.invoice_date}
                    </div>
                  </div>
                  <div className="text-end">
                    <span className="font-semibold">
                      <MoneyText value={b.grand_total} />
                    </span>
                    <div className={`text-xs ${b.paid_method ? 'text-slate-500' : 'font-semibold text-amber-700'}`}>
                      {b.paid_method ? t(`sales.method.${b.paid_method}`) : t('bills.unpaid')}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </div>
  )
}

function Figure({ label, value, strong, note }: { label: string; value?: string; strong?: boolean; note?: string }) {
  const negative = value !== undefined && Money.of(value).isNegative()
  return (
    <div className="rounded-lg bg-slate-50 px-3 py-2">
      <dt className="text-xs font-medium text-slate-600">{label}</dt>
      <dd className={`mt-1 text-lg ${strong ? 'font-bold' : 'font-semibold'} ${negative ? 'text-red-700' : ''}`}>
        {value === undefined ? '…' : <MoneyText value={value} />}
      </dd>
      {note && <dd className="text-xs font-semibold text-amber-700">{note}</dd>}
    </div>
  )
}
