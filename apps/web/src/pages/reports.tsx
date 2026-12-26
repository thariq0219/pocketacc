import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useBranches, useBusiness, useLocalName } from '../app/business'
import { AppLayout } from '../app/layouts'
import { useErrorText } from '../components/hooks'
import { PeriodPicker } from '../components/StatementToolbar'
import {
  Alert,
  Button,
  Card,
  Code,
  EmptyState,
  MoneyText,
  PageHeader,
  QtyText,
  SelectField,
  Spinner,
  Table,
  Td,
  Th,
} from '../components/ui'
import {
  FINANCIAL_KINDS,
  REPORT_KINDS,
  reportService,
  SIMPLE_KINDS,
  type ProfitAndLoss,
  type ReportKind,
  type ReportRow,
  type TableKind,
  type VatSummary,
} from '../data/api/reports'
import { columnsFor, profitCsv, reportCsv, totals, vatCsv, type Column } from '../domain/reportTable'

const todayLocal = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Muscat' }).format(new Date())
const monthStart = (d: string) => `${d.slice(0, 8)}01`

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob(['\uFEFF' + text], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}

/** Sales, purchases and VAT reports with CSV export and print / save as PDF. */
export function ReportsPage() {
  const { t } = useTranslation()
  const errorText = useErrorText()
  const name = useLocalName()
  const { businessId, can, membership } = useBusiness()
  const branches = useBranches(businessId)
  const salesOk = can('report.sales') || can('sale.view_all')
  const finOk = can('report.financial')
  // Simple accounts: no till, so no cashier / item reports; profit and loss comes first.
  const kinds = (membership.edition === 'simple' ? SIMPLE_KINDS : REPORT_KINDS).filter((k) =>
    FINANCIAL_KINDS.includes(k) ? finOk : salesOk,
  )
  const [kind, setKind] = useState<ReportKind>(() => kinds[0] ?? 'sales_by_day')
  const [to, setTo] = useState(todayLocal)
  const [from, setFrom] = useState(() => monthStart(todayLocal()))
  const [branch, setBranch] = useState('')
  const active = (branches.data ?? []).filter((b) => b.is_active)
  const tableKind: TableKind | null = kind === 'vat_summary' || kind === 'profit_and_loss' ? null : kind

  const report = useQuery({
    queryKey: ['report', businessId, kind, from, to, branch],
    queryFn: () => reportService.run(businessId, kind, from, to, branch || undefined),
    enabled: kinds.includes(kind) && Boolean(from) && Boolean(to),
  })

  const label = (c: Column) => t(`reports.col.${c.label}`)
  const display = (c: Column, r: ReportRow): string | number | null => {
    if (c.key === 'name_en') return name(String(r.name_en ?? ''), (r.name_ar as string | null) ?? null) || t('reports.none')
    if (c.key === 'method') return t(`sales.method.${r.method}`)
    if (c.key === 'kind') return t(`reports.docKind.${r.kind}`)
    if (c.key === 'type') return t(`bills.kind.${r.type}`)
    return r[c.key]
  }
  const fileName = `${kind}_${from}_${to}.csv`

  const exportCsv = () => {
    const d = report.data
    if (!d) return
    if (d.summary && kind === 'profit_and_loss')
      return download(
        fileName,
        profitCsv(d.summary as ProfitAndLoss, (k) => t(`reports.pl.${k}`), name),
      )
    if (d.summary)
      return download(
        fileName,
        vatCsv(d.summary as VatSummary, (k) => t(`reports.vat.${k}`)),
      )
    if (!tableKind) return
    const cols = columnsFor(tableKind, !!d.financial)
    download(fileName, reportCsv(d.rows ?? [], cols, label, display, t('reports.total')))
  }

  if (kinds.length === 0)
    return (
      <AppLayout>
        <Alert>{t('errors.forbidden')}</Alert>
      </AppLayout>
    )

  return (
    <AppLayout>
      <PageHeader
        title={t('reports.title')}
        actions={
          <div className="no-print flex flex-wrap gap-2">
            <Button variant="secondary" disabled={!report.data} onClick={exportCsv}>
              {t('reports.csv')}
            </Button>
            <Button variant="secondary" disabled={!report.data} onClick={() => window.print()}>
              {t('reports.pdf')}
            </Button>
          </div>
        }
      />
      <Card className="no-print mb-4 flex flex-wrap items-end gap-3">
        <div className="min-w-56">
          <SelectField label={t('reports.report')} value={kind} onChange={(e) => setKind(e.target.value as ReportKind)}>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {t(`reports.kind.${k}`)}
              </option>
            ))}
          </SelectField>
        </div>
        <PeriodPicker
          from={from}
          to={to}
          onChange={(f, tt) => {
            setFrom(f || monthStart(tt))
            setTo(tt)
          }}
        />
        {active.length > 1 && (
          <div className="min-w-44">
            <SelectField label={t('reports.branch')} value={branch} onChange={(e) => setBranch(e.target.value)}>
              <option value="">{t('reports.allBranches')}</option>
              {active.map((b) => (
                <option key={b.id} value={b.id}>
                  {name(b.name_en, b.name_ar)}
                </option>
              ))}
            </SelectField>
          </div>
        )}
      </Card>

      <div className="print-area space-y-3">
        <div>
          <h2 className="text-lg font-semibold">{t(`reports.kind.${kind}`)}</h2>
          <p className="text-sm text-slate-600" dir="ltr">
            {from} → {to}
            {branch &&
              ` · ${name(active.find((b) => b.id === branch)?.name_en ?? '', active.find((b) => b.id === branch)?.name_ar ?? null)}`}
          </p>
        </div>
        {report.isError ? (
          <Alert>{errorText(report.error)}</Alert>
        ) : !report.data ? (
          <Spinner />
        ) : report.data.summary && kind === 'profit_and_loss' ? (
          <ProfitLossView p={report.data.summary as ProfitAndLoss} />
        ) : report.data.summary ? (
          <VatSummaryView s={report.data.summary as VatSummary} />
        ) : tableKind && (report.data.rows ?? []).length === 0 ? (
          <EmptyState>{t('reports.empty')}</EmptyState>
        ) : (
          tableKind && (
            <ReportTable
              rows={report.data.rows ?? []}
              columns={columnsFor(tableKind, !!report.data.financial)}
              label={label}
              display={display}
            />
          )
        )}
        <p className="text-xs text-slate-500">
          {t(`reports.note.${kind === 'profit_and_loss' ? 'profit' : FINANCIAL_KINDS.includes(kind) ? 'purchases' : 'sales'}`)}
        </p>
      </div>
    </AppLayout>
  )
}

function ReportTable({
  rows,
  columns,
  label,
  display,
}: {
  rows: ReportRow[]
  columns: Column[]
  label: (c: Column) => string
  display: (c: Column, r: ReportRow) => string | number | null
}) {
  const { t } = useTranslation()
  const sum = totals(rows, columns)
  const numeric = (c: Column) => c.type === 'money' || c.type === 'qty' || c.type === 'int'
  const show = (c: Column, v: string | number | null) =>
    v === null || v === '' ? (
      '—'
    ) : c.type === 'money' ? (
      <MoneyText value={String(v)} />
    ) : c.type === 'qty' ? (
      <QtyText value={String(v)} />
    ) : c.type === 'code' ? (
      <Code>{String(v)}</Code>
    ) : (
      String(v)
    )
  return (
    <Table>
      <thead>
        <tr>
          {columns.map((c) => (
            <Th key={c.key} end={numeric(c)}>
              {label(c)}
            </Th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        {rows.map((r, i) => (
          <tr key={i}>
            {columns.map((c) => (
              <Td key={c.key} end={numeric(c)}>
                {show(c, display(c, r))}
              </Td>
            ))}
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr className="border-t-2 border-slate-300 font-semibold">
          {columns.map((c, i) => (
            <Td key={c.key} end={numeric(c)}>
              {i === 0 ? t('reports.total') : sum[c.key] !== undefined ? show(c, sum[c.key]) : ''}
            </Td>
          ))}
        </tr>
      </tfoot>
    </Table>
  )
}

function ProfitLossView({ p }: { p: ProfitAndLoss }) {
  const { t } = useTranslation()
  const name = useLocalName()
  const line = (label: string, value: string, strong = false, indent = false) => (
    <div className={`flex justify-between gap-3 py-1.5 ${strong ? 'font-semibold' : ''} ${indent ? 'ps-4 text-slate-600' : ''}`}>
      <span>{label}</span>
      <MoneyText value={value} />
    </div>
  )
  const loss = p.net_profit.startsWith('-')
  return (
    <Card className="max-w-xl">
      <div className="divide-y divide-slate-100 text-sm">
        {line(t('reports.pl.sales'), p.sales)}
        {line(t('reports.pl.costOfSales'), p.cost_of_sales)}
        {line(t('reports.pl.grossProfit'), p.gross_profit, true)}
        <div className="py-1.5 font-medium">{t('reports.pl.expenses')}</div>
        {p.expenses.length === 0 ? (
          <div className="py-1.5 ps-4 text-slate-500">{t('reports.pl.noExpenses')}</div>
        ) : (
          p.expenses.map((e) => <div key={e.category_id}>{line(name(e.name_en, e.name_ar), e.amount, false, true)}</div>)
        )}
        {line(t('reports.pl.expensesTotal'), p.expenses_total)}
        <div className={`flex justify-between gap-3 py-2 text-base font-bold ${loss ? 'text-red-700' : 'text-emerald-800'}`}>
          <span>{t(loss ? 'reports.pl.netLoss' : 'reports.pl.netProfit')}</span>
          <MoneyText value={loss ? p.net_profit.slice(1) : p.net_profit} />
        </div>
      </div>
    </Card>
  )
}

function VatSummaryView({ s }: { s: VatSummary }) {
  const { t } = useTranslation()
  const net = s.net_vat
  return (
    <div className="space-y-3">
      <Table>
        <thead>
          <tr>
            <Th>{t('reports.vat.outputVat')}</Th>
            <Th end>{t('reports.vat.rate')}</Th>
            <Th end>{t('reports.vat.taxable')}</Th>
            <Th end>{t('reports.vat.vat')}</Th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {s.output.map((o) => (
            <tr key={`${o.tax_code}-${o.rate}`}>
              <Td>
                <Code>{o.tax_code}</Code>
              </Td>
              <Td end>{o.rate}%</Td>
              <Td end>
                <MoneyText value={o.taxable} />
              </Td>
              <Td end>
                <MoneyText value={o.vat} />
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
      <Card>
        <dl className="grid grid-cols-2 gap-y-1 text-sm sm:max-w-md">
          <dt className="text-slate-600">{t('reports.vat.outputVat')}</dt>
          <dd className="text-end">
            <MoneyText value={s.output_vat} />
          </dd>
          <dt className="text-slate-600">{t('reports.vat.inputVat')}</dt>
          <dd className="text-end">
            <MoneyText value={s.input_vat} />
          </dd>
          <dt className="font-semibold">{t(net.startsWith('-') ? 'reports.vat.refundable' : 'reports.vat.payable')}</dt>
          <dd className="text-end font-semibold">
            <MoneyText value={net.startsWith('-') ? net.slice(1) : net} />
          </dd>
        </dl>
        <p className="mt-2 text-xs text-slate-500">{t('reports.vat.disclaimer')}</p>
      </Card>
    </div>
  )
}
