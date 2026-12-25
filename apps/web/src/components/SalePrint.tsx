import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useBranches, useBusiness, useBusinessLogo, useBusinessProfile } from '../app/business'
import { salesService, type ReceiptPaper } from '../data/api/sales'
import { branchLabel, buildReceipt, type ReceiptModel } from '../domain/receipt'
import { PrintDocument, PrintPortal } from './Receipt'
import { Alert, Button, Spinner } from './ui'
import { useErrorText } from './hooks'

/** Preview + print for any document model; the paper defaults to the business setting. */
export function DocumentPrint({ model: base, compact }: { model: ReceiptModel; compact?: boolean }) {
  const { t } = useTranslation()
  const { businessId } = useBusiness()
  const logo = useBusinessLogo(businessId)
  const model = logo ? { ...base, logo } : base
  const [paper, setPaper] = useState<ReceiptPaper>(base.paper)
  const options: ReceiptPaper[] = model.kind === 'proforma' ? ['a4'] : ['80mm', '58mm', 'a4']
  return (
    <div className="space-y-3">
      <div className="no-print flex flex-wrap items-center gap-2">
        {options.length > 1 &&
          options.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setPaper(p)}
              aria-pressed={paper === p}
              className={`min-h-11 rounded-lg px-3 text-sm font-medium ring-1 ${
                paper === p ? 'bg-brand-50 text-brand-800 ring-brand-600' : 'text-slate-700 ring-slate-300 hover:bg-slate-50'
              }`}
            >
              {t(`settings.paperOptions.${p}`)}
            </button>
          ))}
        <Button onClick={() => window.print()}>{model.kind === 'proforma' ? t('proformas.print') : t('pos.printReceipt')}</Button>
      </div>
      <div
        className={`overflow-auto rounded-lg bg-slate-100 p-3 ${compact ? 'max-h-[50vh]' : 'max-h-[70vh]'}`}
        aria-hidden="true"
      >
        <div className={paper === 'a4' ? 'origin-top scale-[0.6] sm:scale-75' : ''}>
          <PrintDocument r={model} paper={paper} />
        </div>
      </div>
      <PrintPortal paper={paper}>
        <PrintDocument r={model} paper={paper} />
      </PrintPortal>
    </div>
  )
}

/** Loads a sale and shows its receipt / invoice ready to print. */
export function SalePrint({ businessId, saleId, compact }: { businessId: string; saleId: string; compact?: boolean }) {
  const errorText = useErrorText()
  const business = useBusinessProfile(businessId)
  const branches = useBranches(businessId)
  const sale = useQuery({ queryKey: ['sale', saleId], queryFn: () => salesService.sale(saleId) })
  if (sale.isError) return <Alert>{errorText(sale.error)}</Alert>
  if (business.isError) return <Alert>{errorText(business.error)}</Alert>
  if (!sale.data || !business.data) return <Spinner />
  const branch = branches.data?.find((b) => b.id === sale.data.header.branch_id)
  const model = buildReceipt(sale.data, business.data, branch ? branchLabel(branch) : '')
  return <DocumentPrint model={model} compact={compact} />
}
