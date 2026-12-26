import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { useParams } from 'react-router-dom'
import { useErrorText } from '../components/hooks'
import { A4Invoice } from '../components/Receipt'
import { SharePdfButton } from '../components/SalePrint'
import { Alert, Badge, Card, MoneyText, Spinner } from '../components/ui'
import { publicService, publicToSaleDetail } from '../data/api/public'
import { salesService } from '../data/api/sales'
import { arabicDocs, branchLabel, buildReceipt } from '../domain/receipt'

/**
 * Public, read-only copy of one invoice or credit note, opened by scanning its QR code.
 * No sign-in; the unguessable token in the address is the only key.
 */
export function PublicInvoicePage() {
  const { token = '' } = useParams()
  // Keep shared invoices out of search engines and link previews' caches.
  useEffect(() => {
    const meta = document.createElement('meta')
    meta.name = 'robots'
    meta.content = 'noindex, nofollow, noarchive'
    document.head.appendChild(meta)
    return () => meta.remove()
  }, [])
  const { t, i18n } = useTranslation()
  const errorText = useErrorText()
  const doc = useQuery({ queryKey: ['public-document', token], queryFn: () => publicService.document(token), retry: 1 })
  const logoPath = (doc.data?.business.settings?.logo_path as string | undefined) ?? null
  const logo = useQuery({
    queryKey: ['business-logo', logoPath],
    queryFn: () => salesService.logoDataUrl(logoPath!),
    enabled: Boolean(logoPath),
    staleTime: Infinity,
  })

  const d = doc.data
  const model = d
    ? {
        ...buildReceipt(
          publicToSaleDetail(d),
          d.business,
          d.branch ? branchLabel(d.branch, arabicDocs(d.business.settings)) : '',
        ),
        paper: 'a4' as const,
        showQr: false,
        logo: logo.data ?? null,
      }
    : null
  const name = d ? (i18n.language === 'ar' && d.business.name_ar) || d.business.name_en : ''

  return (
    <div className="min-h-screen bg-slate-50 px-3 py-6">
      <div className="mx-auto max-w-3xl space-y-4">
        {doc.isPending && <Spinner />}
        {doc.isError && <Alert>{errorText(doc.error)}</Alert>}
        {doc.isSuccess && !d && <Alert>{t('publicDoc.notFound')}</Alert>}
        {d && model && (
          <>
            <Card>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  {model.logo && <img src={model.logo} alt="" className="max-h-14 max-w-28 object-contain" />}
                  <div>
                    <div className="text-lg font-bold">{name}</div>
                    <div className="text-sm text-slate-600">
                      {t(`receipt.${model.kind}`)} · <span dir="ltr">{model.number}</span>
                    </div>
                  </div>
                </div>
                <Badge tone={model.voided ? 'red' : 'green'}>{model.voided ? t('publicDoc.voided') : t('publicDoc.valid')}</Badge>
              </div>
              <div className="mt-3 text-3xl font-bold">
                <MoneyText value={model.totals.total} />
              </div>
              {d.credit_note && (
                <p className="mt-1 text-sm text-red-700">{t('publicDoc.reversedBy', { number: d.credit_note.invoice_number })}</p>
              )}
              {(d.returns ?? []).map((r) => (
                <p key={r.invoice_number} className="mt-1 text-sm text-amber-700">
                  {t('publicDoc.returnedBy', { number: r.invoice_number, total: r.total })}
                </p>
              ))}
              <div className="mt-3 flex flex-wrap gap-2">
                <SharePdfButton model={model} />
              </div>
            </Card>
            <div className="overflow-x-auto rounded-lg bg-white p-3 shadow-sm ring-1 ring-slate-200">
              <div className="[zoom:0.5] sm:[zoom:0.8] md:[zoom:1]">
                <A4Invoice r={model} />
              </div>
            </div>
            <p className="text-center text-xs text-slate-500">{t('publicDoc.footer')}</p>
          </>
        )}
      </div>
    </div>
  )
}
