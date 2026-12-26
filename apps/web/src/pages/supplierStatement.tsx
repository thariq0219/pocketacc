import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useBusiness, useBusinessLogo, useBusinessProfile } from '../app/business'
import { AppLayout } from '../app/layouts'
import { useErrorText } from '../components/hooks'
import { PaymentVoucherModal } from '../components/PaymentVoucherModal'
import { PeriodPicker, StatementToolbar } from '../components/StatementToolbar'
import { Alert, Button, Card, Code, MoneyText, PageHeader, Spinner, Table, Td, Th } from '../components/ui'
import { purchasingService } from '../data/api/purchasing'
import { Money } from '../domain/money'
import { localToday } from '../domain/overview'
import { buildStatement } from '../domain/receipt'
import { formatDate } from '../i18n/format'
import type { Language } from '../i18n'

/** Statement of account with a supplier for a period: purchases, returns and payments. */
export function SupplierStatementPage() {
  const { id = '' } = useParams()
  const { t, i18n } = useTranslation()
  const lang = i18n.language as Language
  const errorText = useErrorText()
  const navigate = useNavigate()
  const { businessId } = useBusiness()
  const profile = useBusinessProfile(businessId)
  const logo = useBusinessLogo(businessId)
  const [period, setPeriod] = useState(() => ({ from: '', to: localToday() }))
  const [openedAt] = useState(() => new Date().toISOString())
  const [voucher, setVoucher] = useState<string | null>(null)
  const st = useQuery({
    queryKey: ['supplier-statement', businessId, id, period.from, period.to],
    queryFn: () => purchasingService.supplierStatement(businessId, id, period.from, period.to),
    placeholderData: keepPreviousData,
  })

  if (st.isPending) return <Spinner />
  if (st.isError)
    return (
      <AppLayout>
        <Alert>{errorText(st.error)}</Alert>
      </AppLayout>
    )
  const s = st.data
  const statement = profile.data
    ? { ...buildStatement('supplier', s.supplier, s, profile.data, openedAt), logo: logo.logo ?? null }
    : null
  const owed = Money.of(s.balance).compare(Money.zero()) > 0

  return (
    <AppLayout>
      <PageHeader
        title={`${t('statement.title')} · ${s.supplier.name}`}
        actions={
          <Button variant="secondary" onClick={() => navigate('/suppliers')}>
            {t('common.back')}
          </Button>
        }
      />
      <div className="space-y-4">
        <Card>
          <div className="text-sm text-slate-500">{t('statement.supplierBalance')}</div>
          <div className={`text-3xl font-bold ${owed ? 'text-red-700' : 'text-slate-900'}`}>
            <MoneyText value={s.balance} />
          </div>
        </Card>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <PeriodPicker from={period.from} to={period.to} onChange={(from, to) => setPeriod({ from, to })} />
          {statement && <StatementToolbar model={statement} />}
        </div>
        <Table>
          <thead>
            <tr>
              <Th>{t('common.date')}</Th>
              <Th>{t('account.entry')}</Th>
              <Th end>{t('statement.purchased')}</Th>
              <Th end>{t('statement.paidOrReturned')}</Th>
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
                  {t(`statement.kind.${e.kind}`)}{' '}
                  {e.kind === 'purchase' ? (
                    <Link to={`/purchases/${e.id}`} className="text-brand-700 hover:underline">
                      <Code>{e.number}</Code>
                    </Link>
                  ) : e.kind === 'payment' ? (
                    <button
                      type="button"
                      onClick={() => setVoucher(e.id)}
                      className="text-brand-700 hover:underline"
                      aria-label={`${t('suppliers.voucher')} ${e.number}`}
                    >
                      <Code>{e.number}</Code>
                    </button>
                  ) : (
                    e.number && <Code>{e.number}</Code>
                  )}
                  {e.kind === 'purchase' && e.note && (
                    <span className="block text-xs text-slate-500">
                      {t('purchasing.supplierInvoiceNo')}: {e.note}
                    </span>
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
      </div>
      {voucher && <PaymentVoucherModal paymentId={voucher} onClose={() => setVoucher(null)} />}
    </AppLayout>
  )
}
