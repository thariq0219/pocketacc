import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { useAuth } from '../app/AuthProvider'
import { refreshStock } from '../app/business'
import { requestPersistence } from '../lib/offline/db'
import { receiptDate } from '../domain/receipt'
import { useCatalogInfo, useOnline, useOutbox } from '../lib/offline/hooks'
import { Button } from './ui'
import { catalogInfo, refreshCatalog } from '../lib/offline/catalog'
import { notifyOffline } from '../lib/offline/events'
import { maybeRefreshRecentSales } from '../lib/offline/recentSales'
import { recoverOutbox, syncOutbox } from '../lib/offline/sync'

let recovered: Promise<void> | null = null
/** Set while the browser is offline, so the first run after it reconnects refreshes everything. */
let wentOffline = false

/**
 * Keeps this device in step with the server for the signed-in user and active business: at start,
 * when the connection returns, when the app regains focus and every 30 seconds it sends waiting
 * sales, then refreshes the catalog copy (on devices that keep one) and the recent-sales copy.
 * When the connection returns both copies are refreshed at once. Renders nothing.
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
    if (!online) wentOffline = true
    if (!businessId || !userId || !online) return
    const onSynced = () => {
      void Promise.all([
        qc.invalidateQueries({ queryKey: ['sales', businessId] }),
        qc.invalidateQueries({ queryKey: ['cash-session', businessId] }),
        refreshStock(qc, businessId),
      ])
    }
    const run = (force = false) => {
      if (!navigator.onLine) return
      recovered ??= recoverOutbox().catch(() => undefined)
      void recovered
        .then(() => syncOutbox(businessId, userId, { onSynced }))
        .then((r) => refreshCopies(businessId, userId, force || r.synced > 0))
        .catch(() => undefined)
    }
    run(wentOffline)
    wentOffline = false
    const tick = () => run()
    const timer = window.setInterval(tick, 30_000)
    window.addEventListener('focus', tick)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', tick)
    }
  }, [businessId, userId, online, qc])

  return null
}

/** Catalog (only where this device sells) and recent sales; each failure is left for the next run. */
async function refreshCopies(businessId: string, userId: string, force: boolean) {
  await Promise.all([
    catalogInfo(businessId).then((info) => (info ? refreshCatalog(businessId, force) : undefined)),
    maybeRefreshRecentSales(businessId, userId, force),
  ]).catch(() => undefined)
  notifyOffline()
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

/**
 * POS: when this till's product copy was last updated, with a button to update it now (products,
 * prices, customers, menu and recent sales). It also updates by itself; this is for "right now".
 */
export function ProductSyncBar({ businessId }: { businessId: string }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const online = useOnline()
  const { session } = useAuth()
  const userId = session?.user.id
  const info = useCatalogInfo(businessId)
  const sync = useMutation({
    mutationFn: async () => {
      const r = await refreshCatalog(businessId, true)
      await qc.invalidateQueries({ queryKey: ['menu', businessId] })
      if (userId) await maybeRefreshRecentSales(businessId, userId, true).catch(() => undefined)
      notifyOffline()
      return r
    },
  })
  return (
    <div className="mb-3 flex flex-wrap items-center justify-end gap-2 text-xs text-slate-600">
      <span role="status">
        {sync.isError
          ? t('sync.productsFailed')
          : sync.isSuccess
            ? t('sync.catalogDone', { count: sync.data.items })
            : info
              ? t('sync.productsUpdated', { time: receiptDate(info.synced_at) })
              : t('sync.catalogNone')}
      </span>
      <Button
        variant="secondary"
        className="min-h-9 px-3 text-xs"
        disabled={!online || sync.isPending}
        loading={sync.isPending}
        onClick={() => sync.mutate()}
      >
        {t('sync.syncProducts')}
      </Button>
    </div>
  )
}
