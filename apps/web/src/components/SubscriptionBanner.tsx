import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../app/AuthProvider'
import { businessService, type Subscription } from '../data/api/services'
import { subscriptionNotice } from '../domain/subscription'
import { formatDate } from '../i18n/format'
import type { Language } from '../i18n'
import { Alert, SupportText } from './ui'

/**
 * On every screen: read-only (for everyone in the business), or, for the owner, a warning in the
 * last two weeks of the trial or subscription and during the grace days. The database enforces it;
 * this only explains it in time.
 */
export function SubscriptionBanner() {
  const { t, i18n } = useTranslation()
  const { active } = useAuth()
  const [sub, setSub] = useState<{ id: string; sub: Subscription | null } | null>(null)
  const businessId = active?.business_id
  const owner = active?.role_code === 'owner' && active.access === 'full'

  useEffect(() => {
    if (!businessId || !owner || !navigator.onLine) return
    let cancelled = false
    // A failure here must never break the page it sits on.
    Promise.resolve()
      .then(() => businessService.currentSubscription(businessId))
      .then((s) => !cancelled && setSub({ id: businessId, sub: s }))
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [businessId, owner])

  if (!active) return null
  if (active.access === 'read_only')
    return (
      <div className="mb-4">
        <Alert tone="warning">
          <SupportText text={t('business.readOnlyBanner')} />
        </Alert>
      </div>
    )
  const notice = owner && sub && sub.id === businessId ? subscriptionNotice(sub.sub) : null
  if (!notice) return null
  const lang = i18n.language as Language
  const text =
    notice.kind === 'grace'
      ? t('subscription.grace', { date: formatDate(notice.readOnlyAt, lang) })
      : t(notice.trial ? 'subscription.trialEnding' : 'subscription.ending', { date: formatDate(notice.ends, lang) })
  return (
    <div className="mb-4">
      <Alert tone="warning">
        <SupportText text={text} />
      </Alert>
    </div>
  )
}
