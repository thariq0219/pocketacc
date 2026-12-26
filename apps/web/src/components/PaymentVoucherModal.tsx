import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useBusiness, useBusinessLogo, useBusinessProfile } from '../app/business'
import { purchasingService } from '../data/api/purchasing'
import type { ReceiptPaper } from '../data/api/sales'
import { buildPaymentVoucher } from '../domain/receipt'
import { useErrorText } from './hooks'
import { PaymentVoucherDoc, PrintPortal } from './Receipt'
import { PdfShareButton } from './SalePrint'
import { Alert, Button, Modal, Spinner } from './ui'

const PAPERS: ReceiptPaper[] = ['80mm', '58mm', 'a4']

/**
 * Payment voucher (PV-…) for a payment made to a supplier: preview, print (roll or A4) or share
 * as PDF. Right after recording, it also says what is still owed.
 */
export function PaymentVoucherModal({
  paymentId,
  justRecorded = false,
  onClose,
}: {
  paymentId: string
  justRecorded?: boolean
  onClose: () => void
}) {
  const { t } = useTranslation()
  const errorText = useErrorText()
  const { businessId } = useBusiness()
  const profile = useBusinessProfile(businessId)
  const logo = useBusinessLogo(businessId)
  const [paper, setPaper] = useState<ReceiptPaper | null>(null)
  const voucher = useQuery({
    queryKey: ['supplier-payment-voucher', paymentId],
    queryFn: () => purchasingService.paymentVoucher(paymentId),
  })

  const v = voucher.data
  const base = v && profile.data ? buildPaymentVoucher(v, profile.data, justRecorded) : null
  const model = base ? { ...base, paper: paper ?? base.paper, logo: logo.logo ?? null } : null

  return (
    <Modal open title={v ? t('suppliers.voucherTitle', { number: v.number }) : t('suppliers.voucher')} onClose={onClose}>
      {voucher.isPending || profile.isPending ? (
        <Spinner />
      ) : voucher.isError ? (
        <Alert>{errorText(voucher.error)}</Alert>
      ) : !model || !v ? (
        <Alert>{t('errors.generic')}</Alert>
      ) : (
        <div className="space-y-3">
          {justRecorded && (
            <Alert tone="success">
              {t('suppliers.paidDone', { number: v.number, amount: model.amount, name: v.supplier.name })}
            </Alert>
          )}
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
            <PdfShareButton fileName={v.number}>
              <PaymentVoucherDoc r={{ ...model, paper: 'a4' }} />
            </PdfShareButton>
            <Button variant="secondary" onClick={onClose}>
              {t('common.close')}
            </Button>
          </div>
          <div className="max-h-[50vh] overflow-auto rounded-lg bg-slate-100 p-3" aria-hidden="true">
            <div className={model.paper === 'a4' ? 'origin-top scale-[0.6] sm:scale-75' : ''}>
              <PaymentVoucherDoc r={model} />
            </div>
          </div>
          <PrintPortal paper={model.paper}>
            <PaymentVoucherDoc r={model} />
          </PrintPortal>
        </div>
      )}
    </Modal>
  )
}
