import { useTranslation } from 'react-i18next'
import { applyUpdate, useUpdateReady } from '../lib/appUpdate'
import { Button } from './ui'

/** Shown when a newer version of PocketAcc is ready; updating reloads the page. */
export function UpdateBanner() {
  const { t } = useTranslation()
  const ready = useUpdateReady()
  if (!ready) return null
  return (
    <div
      role="status"
      className="fixed inset-x-0 bottom-0 z-50 flex flex-wrap items-center justify-center gap-3 bg-slate-900 px-4 py-2 text-sm text-white print:hidden"
    >
      <span>{t('update.ready')}</span>
      <Button variant="secondary" className="min-h-9" onClick={() => void applyUpdate()}>
        {t('update.now')}
      </Button>
    </div>
  )
}
