import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { useAuth } from '../app/AuthProvider'
import { refreshStock } from '../app/business'
import { requestPersistence } from '../lib/offline/db'
import { useOnline, useOutbox } from '../lib/offline/hooks'
import { recoverOutbox, syncOutbox } from '../lib/offline/sync'

let recovered: Promise<void> | null = null

/**
 * Runs the sync engine for the signed-in user and active business: at start, when the
 * connection returns, when the app regains focus and every 30 seconds. Renders nothing.
 */
export function OfflineRunner() {
  const { active, session } = useAuth()
  const qc = useQueryClient()
  const online = useOnline()
  const businessId = active?.business_id
  const userId = session?.user.id

  useEffect(() => {
    void requestPersistence()
  }, [])

  useEffect(() => {
    if (!businessId || !userId || !online) return
    const onSynced = () => {
      void Promise.all([
        qc.invalidateQueries({ queryKey: ['sales', businessId] }),
        qc.invalidateQueries({ queryKey: ['cash-session', businessId] }),
        refreshStock(qc, businessId),
      ])
    }
    const run = () => {
      if (!navigator.onLine) return
      recovered ??= recoverOutbox().catch(() => undefined)
      void recovered.then(() => syncOutbox(businessId, userId, { onSynced })).catch(() => undefined)
    }
    run()
    const timer = window.setInterval(run, 30_000)
    window.addEventListener('focus', run)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', run)
    }
  }, [businessId, userId, online, qc])

  return null
}

/** Header status: shown only when offline or when sales are waiting / need attention. */
export function SyncBadge({ businessId }: { businessId: string }) {
  const { t } = useTranslation()
  const online = useOnline()
  const outbox = useOutbox(businessId)
  const waiting = outbox.filter((e) => e.state === 'pending' || e.state === 'synchronizing' || e.state === 'failed').length
  const attention = outbox.filter((e) => e.state === 'requires_attention').length
  if (online && waiting === 0 && attention === 0) return null
  const tone = attention > 0 ? 'bg-red-100 text-red-800' : online ? 'bg-sky-100 text-sky-800' : 'bg-amber-100 text-amber-900'
  const parts = [
    !online && t('sync.offline'),
    waiting > 0 && t('sync.waiting', { count: waiting }),
    attention > 0 && t('sync.attention', { count: attention }),
  ].filter(Boolean)
  return (
    <Link
      to="/sync"
      className={`min-h-11 content-center rounded-lg px-3 text-sm font-medium ${tone}`}
      aria-label={`${t('sync.title')}: ${parts.join(', ')}`}
    >
      {parts.join(' · ')}
    </Link>
  )
}
