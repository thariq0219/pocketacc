import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toAppError } from '../data/api/errors'
import type { ReceiptModel } from '../domain/receipt'
import { publicDocumentUrl, qrDataUrl } from '../lib/pdf'

export function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms)
    return () => clearTimeout(id)
  }, [value, ms])
  return v
}

/** Translate any backend error into the user's language. */
export function useErrorText() {
  const { t } = useTranslation()
  return (e: unknown) => t(`errors.${toAppError(e).key}`, { defaultValue: t('errors.generic') })
}

/** QR image for a document's public view (null when switched off or not a sale). */
export function useDocumentQr(model: Pick<ReceiptModel, 'publicToken' | 'showQr'>) {
  const url = model.publicToken && model.showQr ? publicDocumentUrl(model.publicToken) : null
  const q = useQuery({ queryKey: ['qr', url], queryFn: () => qrDataUrl(url!), enabled: Boolean(url), staleTime: Infinity })
  return { qr: url ? (q.data ?? null) : null, loading: Boolean(url) && q.isPending }
}
