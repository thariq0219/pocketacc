import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useLocation } from 'react-router-dom'
import { useAuth } from '../app/AuthProvider'
import { db } from '../lib/offline/db'
import { syncOutbox } from '../lib/offline/sync'
import { APP_ORIGIN, decideAddress, hostSubdomain, isAppHost, leaveTo } from '../lib/tenantHost'
import { Alert, Button, Card, Spinner } from './ui'

/** Sales on this device the server has not applied yet (they would be stranded on another address). */
async function unsentSales(businessId: string | null): Promise<number> {
  const rows = businessId ? await db.outbox.where('business_id').equals(businessId).toArray() : await db.outbox.toArray()
  return rows.filter((e) => e.state !== 'synced').length
}

const addressOf = (url: string) => new URL(url).host

/**
 * Keeps each business on its own address. Before leaving, sales made offline are sent first;
 * if some cannot be sent, the move waits (they stay reachable in the sync center).
 */
export function AddressGuard({ children }: { children: ReactNode }) {
  const { t, i18n } = useTranslation()
  const auth = useAuth()
  const { pathname } = useLocation()
  const [onAppHost] = useState(() => isAppHost())
  const [sub] = useState(() => hostSubdomain())
  const [waiting, setWaiting] = useState<{ to: string; left: number } | null>(null)
  const [tries, setTries] = useState(0)

  const decision = decideAddress({
    path: pathname,
    onAppHost,
    hostSubdomain: sub,
    movedTo: auth.movedTo,
    hostBusinessId: auth.hostBusiness?.id ?? null,
    signedIn: !!auth.session,
    membershipsLoaded: auth.membershipsLoaded,
    memberIds: auth.memberships.map((m) => m.business_id),
    isPlatformAdmin: !!auth.profile?.is_platform_admin,
    active: auth.active,
  })
  const to = decision.kind === 'go' ? decision.to : null
  const businessId = decision.kind === 'go' ? decision.businessId : null
  const endSession = decision.kind === 'go' && decision.signOut
  const userId = auth.session?.user.id ?? null
  const { signOut } = auth

  useEffect(() => {
    if (!to) return
    let cancelled = false
    void (async () => {
      if (userId && businessId && navigator.onLine) await syncOutbox(businessId, userId).catch(() => undefined)
      const left = await unsentSales(businessId).catch(() => 0)
      if (cancelled) return
      if (left > 0) return setWaiting({ to, left })
      if (endSession) await signOut().catch(() => undefined)
      if (!cancelled) leaveTo(to)
    })()
    return () => {
      cancelled = true
    }
  }, [to, businessId, endSession, userId, signOut, tries])

  // While waiting, try again when the connection returns and every 30 seconds.
  const isWaiting = !!to && waiting?.to === to
  useEffect(() => {
    if (!isWaiting) return
    const again = () => setTries((n) => n + 1)
    const timer = window.setInterval(again, 30_000)
    window.addEventListener('online', again)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', again)
    }
  }, [isWaiting])

  if (decision.kind === 'not-member') {
    const name = auth.hostBusiness ? (i18n.language === 'ar' && auth.hostBusiness.name_ar) || auth.hostBusiness.name_en : ''
    return (
      <div className="mx-auto max-w-lg p-6">
        <Card className="space-y-4">
          <h1 className="text-xl font-bold">{t('address.notMemberTitle')}</h1>
          <p className="text-slate-700">{t('address.notMember', { name })}</p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void signOut()}>{t('common.signOut')}</Button>
            <a href={APP_ORIGIN} className="inline-flex min-h-11 items-center px-3 font-semibold text-brand-700 underline">
              {t('address.openApp')}
            </a>
          </div>
        </Card>
      </div>
    )
  }

  if (to && isWaiting) {
    const banner = (
      <Alert tone="warning">
        <span className="block font-semibold">{t('address.pendingTitle')}</span>
        {t('address.pending', { count: waiting.left, address: addressOf(to) })}{' '}
        {userId
          ? pathname !== '/sync' && (
              <Link to="/sync" className="font-semibold underline">
                {t('address.openSync')}
              </Link>
            )
          : t('address.pendingSignIn')}
      </Alert>
    )
    // The sync center (and sign-in, to send them) stay usable; everything else waits.
    if (pathname === '/sync' || pathname === '/login') {
      return (
        <>
          <div className="mx-auto max-w-5xl px-4 pt-4">{banner}</div>
          {children}
        </>
      )
    }
    return <div className="mx-auto max-w-lg p-6">{banner}</div>
  }

  if (to) {
    return (
      <div className="mx-auto max-w-lg space-y-3 p-6 text-center">
        <Spinner />
        <p className="text-slate-600">{t('address.moving', { address: addressOf(to) })}</p>
      </div>
    )
  }

  return <>{children}</>
}
