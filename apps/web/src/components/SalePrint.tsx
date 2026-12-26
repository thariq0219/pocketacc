import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useBranches, useBusiness, useBusinessLogo, useBusinessProfile } from '../app/business'
import { salesService, type ReceiptPaper, type SaleDetail } from '../data/api/sales'
import { arabicDocs, branchLabel, buildReceipt, type ReceiptModel } from '../domain/receipt'
import { elementToPdf, shareOrDownload } from '../lib/pdf'
import { A4Invoice, PrintDocument, PrintPortal } from './Receipt'
import { Alert, Button, Spinner } from './ui'
import { useDocumentQr, useErrorText } from './hooks'

/** Share arrow (box with an upward arrow), drawn inline so no icon package is needed. */
function ShareIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M12 3v12M7 8l5-5 5 5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** A4 PDF of a document, shared (phones) or downloaded. */
export function SharePdfButton({ model }: { model: ReceiptModel }) {
  return (
    <PdfShareButton fileName={model.number}>
      <A4Invoice r={{ ...model, paper: 'a4' }} />
    </PdfShareButton>
  )
}

/** PDF of any document rendered off screen at A4 width; shared on phones, downloaded elsewhere. */
export function PdfShareButton({ fileName, children }: { fileName: string; children: ReactNode }) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const share = async () => {
    if (!ref.current) return
    setBusy(true)
    setError('')
    try {
      const safe = fileName.replace(/[^\w.-]+/g, '-') || 'document'
      const file = await elementToPdf(ref.current, `${safe}.pdf`)
      await shareOrDownload(file, fileName)
    } catch {
      setError(t('print.pdfFailed'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Button
        variant="secondary"
        className="px-3"
        onClick={() => void share()}
        loading={busy}
        aria-label={t('print.sharePdf')}
        title={t('print.sharePdf')}
      >
        {!busy && <ShareIcon />}
        <span className="text-xs font-bold">PDF</span>
      </Button>
      {error && <span className="text-sm text-red-700">{error}</span>}
      {/* Full-size A4 copy kept off screen; the PDF is drawn from it. */}
      <div aria-hidden="true" className="pointer-events-none fixed top-0" style={{ insetInlineStart: '-10000px' }}>
        <div ref={ref} className="bg-white">
          {children}
        </div>
      </div>
    </>
  )
}

/**
 * Preview + print for any document model; the paper defaults to the business setting.
 * `onPrinted` runs when the print dialog closes; `autoPrint` opens it as soon as the document is ready.
 */
export function DocumentPrint({
  model: base,
  compact,
  autoPrint,
  onPrinted,
}: {
  model: ReceiptModel
  compact?: boolean
  autoPrint?: boolean
  onPrinted?: () => void
}) {
  const { t } = useTranslation()
  const { businessId } = useBusiness()
  const logo = useBusinessLogo(businessId)
  const qr = useDocumentQr(base)
  const model: ReceiptModel = { ...base, logo: logo.logo ?? base.logo, qr: qr.qr }
  const [paper, setPaper] = useState<ReceiptPaper>(base.paper)
  const options: ReceiptPaper[] = model.kind === 'proforma' ? ['a4'] : ['80mm', '58mm', 'a4']
  const ready = !logo.loading && !qr.loading
  const printed = useRef(false)
  const after = useRef(onPrinted)
  useEffect(() => {
    after.current = onPrinted
  })

  const print = () => {
    window.addEventListener('afterprint', () => after.current?.(), { once: true })
    window.print()
  }

  useEffect(() => {
    if (!autoPrint || !ready || printed.current) return
    // Give the browser a moment to lay out the print copy (logo / QR images) first.
    const timer = setTimeout(() => {
      if (printed.current) return
      printed.current = true
      window.addEventListener('afterprint', () => after.current?.(), { once: true })
      window.print()
    }, 250)
    return () => clearTimeout(timer)
  }, [autoPrint, ready])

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
        <Button onClick={print}>{model.kind === 'proforma' ? t('proformas.print') : t('pos.printReceipt')}</Button>
        <SharePdfButton model={model} />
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

/** Loads a sale and shows its receipt / invoice ready to print (`detail`: a sale made offline). */
export function SalePrint({
  businessId,
  saleId,
  detail,
  compact,
  autoPrint,
  onPrinted,
}: {
  businessId: string
  saleId: string
  detail?: SaleDetail
  compact?: boolean
  autoPrint?: boolean
  onPrinted?: () => void
}) {
  const errorText = useErrorText()
  const business = useBusinessProfile(businessId)
  const branches = useBranches(businessId)
  const sale = useQuery({ queryKey: ['sale', saleId], queryFn: () => salesService.sale(saleId), enabled: !detail })
  const data = detail ?? sale.data
  if (!detail && sale.isError) return <Alert>{errorText(sale.error)}</Alert>
  if (business.isError) return <Alert>{errorText(business.error)}</Alert>
  if (!data || !business.data) return <Spinner />
  const branch = branches.data?.find((b) => b.id === data.header.branch_id)
  const model = buildReceipt(data, business.data, branch ? branchLabel(branch, arabicDocs(business.data.settings)) : '')
  return <DocumentPrint model={model} compact={compact} autoPrint={autoPrint} onPrinted={onPrinted} />
}
