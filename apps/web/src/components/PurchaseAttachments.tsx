import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState, type ChangeEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useBusiness } from '../app/business'
import { ATTACHMENT_TYPES, MAX_ATTACHMENT_BYTES, purchasingService, type PurchaseAttachment } from '../data/api/purchasing'
import { formatDate } from '../i18n/format'
import type { Language } from '../i18n'
import { useErrorText } from './hooks'
import { Alert, Button, Card, Spinner } from './ui'

const sizeText = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`

/**
 * Copies of the supplier's invoice (PDF or photo), kept with the purchase as proof. Files can be
 * added at any time; while the purchase is a draft they can also be removed.
 */
export function PurchaseAttachments({ purchaseId, status }: { purchaseId: string | null; status: string }) {
  const { t, i18n } = useTranslation()
  const errorText = useErrorText()
  const qc = useQueryClient()
  const { businessId, can, canWrite } = useBusiness()
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const canSee = can('purchase.receive') || can('purchase.write')
  const canAdd = (canWrite('purchase.receive') || canWrite('purchase.write')) && status !== 'cancelled'

  const list = useQuery({
    queryKey: ['purchase-attachments', purchaseId],
    queryFn: () => purchasingService.attachments(purchaseId!),
    enabled: Boolean(purchaseId) && canSee,
  })
  const done = () => qc.invalidateQueries({ queryKey: ['purchase-attachments', purchaseId] })

  const upload = useMutation({
    mutationFn: async (files: File[]) => {
      for (const f of files) await purchasingService.addAttachment(businessId, purchaseId!, f)
    },
    onSuccess: done,
    onError: async (e) => {
      setError(errorText(e))
      await done()
    },
  })
  const remove = useMutation({
    mutationFn: (a: PurchaseAttachment) => purchasingService.deleteAttachment(a.id),
    onSuccess: done,
    onError: (e) => setError(errorText(e)),
  })

  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])]
    e.target.value = ''
    setError('')
    if (files.some((f) => !ATTACHMENT_TYPES[f.type])) return setError(t('errors.invalid_attachment_type'))
    if (files.some((f) => f.size > MAX_ATTACHMENT_BYTES)) return setError(t('errors.attachment_too_large'))
    if (files.length) upload.mutate(files)
  }

  const open = async (a: PurchaseAttachment) => {
    // Open the tab now (inside the click) so pop-up blockers allow it, then point it at the file.
    const w = window.open('', '_blank')
    try {
      const url = await purchasingService.attachmentUrl(a.path)
      if (w) {
        w.opener = null
        w.location.href = url
      } else window.location.assign(url)
    } catch (e) {
      w?.close()
      setError(errorText(e))
    }
  }

  if (!canSee) return null
  return (
    <Card className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">{t('purchasing.attachments')}</h2>
          <p className="text-sm text-slate-500">{t('purchasing.attachmentsHint')}</p>
        </div>
        {purchaseId && canAdd && (
          <>
            <Button type="button" variant="secondary" loading={upload.isPending} onClick={() => input.current?.click()}>
              {t('purchasing.attachFile')}
            </Button>
            <input
              ref={input}
              type="file"
              accept={Object.keys(ATTACHMENT_TYPES).join(',')}
              multiple
              className="hidden"
              onChange={onPick}
              aria-label={t('purchasing.attachFile')}
            />
          </>
        )}
      </div>
      {!purchaseId && <p className="text-sm text-slate-600">{t('purchasing.saveFirstToAttach')}</p>}
      {error && <Alert>{error}</Alert>}
      {list.isPending && purchaseId && <Spinner />}
      {list.data && list.data.length === 0 && <p className="text-sm text-slate-600">{t('purchasing.noAttachments')}</p>}
      {list.data && list.data.length > 0 && (
        <ul className="divide-y divide-slate-200">
          {list.data.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div className="min-w-0">
                <div className="truncate text-sm font-medium" dir="auto">
                  {a.mime_type === 'application/pdf' ? 'PDF · ' : ''}
                  {a.file_name}
                </div>
                <div className="text-xs text-slate-500">
                  {sizeText(a.size_bytes)} · {formatDate(a.created_at, i18n.language as Language)}
                </div>
              </div>
              <div className="flex gap-2">
                <Button type="button" variant="ghost" onClick={() => void open(a)}>
                  {t('purchasing.viewAttachment')}
                </Button>
                {status === 'draft' && canAdd && (
                  <Button
                    type="button"
                    variant="ghost"
                    className="text-red-700"
                    loading={remove.isPending && remove.variables?.id === a.id}
                    onClick={() => confirm(t('purchasing.removeAttachmentConfirm')) && remove.mutate(a)}
                  >
                    {t('common.remove')}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}
