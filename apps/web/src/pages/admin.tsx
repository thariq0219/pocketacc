import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../app/AuthProvider'
import { AppLayout } from '../app/layouts'
import { Alert, Badge, Button, Card, Spinner } from '../components/ui'
import { toAppError } from '../data/api/errors'
import { adminService, type AdminBusinessRow, type BusinessStatus } from '../data/api/services'
import { formatDate } from '../i18n/format'
import type { Language } from '../i18n'
import { statusTone } from '../components/status'
import { salesService } from '../data/api/sales'
import { APP_ORIGIN, businessAddress, ROOT_DOMAIN, validSubdomain } from '../lib/tenantHost'

const FILTERS: (BusinessStatus | 'all')[] = ['pending_approval', 'trial', 'active', 'suspended', 'rejected', 'all']

/** Super Admin: review registrations. Every action is re-authorized by admin_set_business_status. */
export function AdminBusinessesPage() {
  const { t, i18n } = useTranslation()
  const { refresh: refreshMemberships } = useAuth()
  const lang = i18n.language as Language
  const [filter, setFilter] = useState<BusinessStatus | 'all'>('pending_approval')
  // Results are tagged with the filter and a reload counter; anything else shows the spinner.
  const [version, setVersion] = useState(0)
  const [result, setResult] = useState<{ key: string; rows: AdminBusinessRow[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  // After approving or activating: a ready-made email to the owner.
  const [told, setTold] = useState<{ b: AdminBusinessRow; kind: 'approved' | 'activated'; ends?: string } | null>(null)
  const [limits, setLimits] = useState<Record<string, { max_users: number | null; used: number }>>({})
  const key = `${filter}:${version}`
  const rows = result?.key === key ? result.rows : null

  useEffect(() => {
    let cancelled = false
    adminService
      .userLimits()
      .then((l) => !cancelled && setLimits(Object.fromEntries(l.map((x) => [x.business_id, x]))))
      .catch(() => undefined)
    adminService
      .listBusinesses(filter === 'all' ? undefined : filter)
      .then((r) => !cancelled && setResult({ key, rows: r }))
      .catch((err) => {
        if (cancelled) return
        setError(t(`errors.${toAppError(err).key}`, { defaultValue: t('errors.generic') }))
        setResult({ key, rows: [] })
      })
    return () => {
      cancelled = true
    }
  }, [filter, key, t])

  const load = useCallback(() => setVersion((v) => v + 1), [])

  async function changeLimit(id: string) {
    const current = limits[id]?.max_users ?? 5
    const input = window.prompt(t('admin.userLimitPrompt'), String(current))
    if (input === null) return
    const n = Number(input)
    if (!Number.isInteger(n) || n < 1 || n > 500) return setError(t('errors.invalid_user_limit'))
    setBusyId(id)
    setError(null)
    try {
      await adminService.setUserLimit(id, n)
      load()
    } catch (err) {
      setError(t(`errors.${toAppError(err).key}`, { defaultValue: t('errors.generic') }))
    } finally {
      setBusyId(null)
    }
  }

  /** Only the platform admin may change an address once set; the old one forwards to the new one. */
  async function changeAddress(b: AdminBusinessRow) {
    const input = window.prompt(t('admin.addressPrompt'), b.subdomain ?? '')
    if (input === null) return
    const name = input.trim().toLowerCase()
    if (!name || name === b.subdomain) return
    if (!validSubdomain(name)) return setError(t('errors.invalid_subdomain'))
    if (
      b.subdomain &&
      !window.confirm(t('admin.addressConfirm', { old: `${b.subdomain}.${ROOT_DOMAIN}`, address: `${name}.${ROOT_DOMAIN}` }))
    )
      return
    setBusyId(b.id)
    setError(null)
    try {
      await salesService.setSubdomain(b.id, name)
      load()
    } catch (err) {
      setError(t(`errors.${toAppError(err).key}`, { defaultValue: t('errors.generic') }))
    } finally {
      setBusyId(null)
    }
  }

  async function changeEdition(b: AdminBusinessRow) {
    const next = b.edition === 'simple' ? 'full' : 'simple'
    if (!window.confirm(t('admin.editionConfirm', { name: b.name_en, edition: t(`admin.editions.${next}`) }))) return
    setBusyId(b.id)
    setError(null)
    try {
      await adminService.setEdition(b.id, next)
      await refreshMemberships()
      load()
    } catch (err) {
      setError(t(`errors.${toAppError(err).key}`, { defaultValue: t('errors.generic') }))
    } finally {
      setBusyId(null)
    }
  }

  async function activate(b: AdminBusinessRow) {
    const input = window.prompt(t(b.status === 'active' ? 'admin.renewPrompt' : 'admin.activatePrompt'), '365')
    if (input === null) return
    const days = Number(input)
    if (!Number.isInteger(days) || days < 1 || days > 3660) return setError(t('errors.invalid_days'))
    setBusyId(b.id)
    setError(null)
    try {
      const ends = await adminService.activate(b.id, days)
      setTold({ b, kind: 'activated', ends })
      await refreshMemberships()
      load()
    } catch (err) {
      setError(t(`errors.${toAppError(err).key}`, { defaultValue: t('errors.generic') }))
    } finally {
      setBusyId(null)
    }
  }

  function ownerEmail({ b, kind, ends }: NonNullable<typeof told>) {
    const values = {
      name: b.name_en,
      owner: b.owner_name,
      address: b.subdomain ? businessAddress(b.subdomain) : APP_ORIGIN,
      date: ends ? formatDate(ends, lang) : '',
    }
    const subject = t(`admin.mail.${kind}Subject`, values)
    const body = t(`admin.mail.${kind}Body`, values)
    return `mailto:${encodeURIComponent(b.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
  }

  async function act(id: string, status: BusinessStatus) {
    let reason: string | undefined
    if (status === 'rejected' || status === 'suspended') {
      reason = window.prompt(t('common.reason')) ?? undefined
      if (reason === undefined) return
    }
    setBusyId(id)
    setError(null)
    try {
      await adminService.setStatus(id, status, reason)
      const row = rows?.find((r) => r.id === id)
      if (status === 'trial' && row?.status === 'pending_approval') setTold({ b: row, kind: 'approved' })
      await refreshMemberships() // the admin may also own the business just approved
      load()
    } catch (err) {
      setError(t(`errors.${toAppError(err).key}`, { defaultValue: t('errors.generic') }))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <AppLayout>
      <h1 className="mb-4 text-2xl font-bold">{t('admin.title')}</h1>
      <div className="mb-4 flex flex-wrap gap-2" role="tablist" aria-label={t('admin.businesses')}>
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            role="tab"
            aria-selected={filter === f}
            onClick={() => setFilter(f)}
            className={`min-h-11 rounded-full px-4 text-sm font-medium ${filter === f ? 'bg-brand-700 text-on-brand' : 'bg-white ring-1 ring-slate-300'}`}
          >
            {f === 'all' ? t('admin.filterAll') : t(`business.statuses.${f}`)}
          </button>
        ))}
      </div>
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      {told && (
        <div className="mb-4">
          <Alert tone="success">
            <span>{t(`admin.mail.${told.kind}Done`, { name: told.b.name_en })} </span>
            <a className="font-semibold underline" href={ownerEmail(told)}>
              {t('admin.mail.send', { email: told.b.email })}
            </a>
          </Alert>
        </div>
      )}
      {rows === null ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <p className="text-slate-500">{t('admin.noBusinesses')}</p>
      ) : (
        <div className="space-y-3">
          {rows.map((b) => (
            <Card key={b.id} className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{(lang === 'ar' && b.name_ar) || b.name_en}</span>
                  <Badge tone={statusTone(b.status)}>{t(`business.statuses.${b.status}`)}</Badge>
                  <Badge>{t(`onboarding.types.${b.business_type}`, { defaultValue: b.business_type })}</Badge>
                  <Badge tone={b.edition === 'simple' ? 'amber' : 'slate'}>{t(`admin.editions.${b.edition ?? 'full'}`)}</Badge>
                </div>
                <p className="mt-1 text-sm text-slate-600">
                  {b.owner_name} · <span className="ltr-code">{b.mobile}</span> · <span className="ltr-code">{b.email}</span>
                  {b.cr_number && (
                    <>
                      {' '}
                      · CR <span className="ltr-code">{b.cr_number}</span>
                    </>
                  )}
                </p>
                <p className="text-xs text-slate-400">
                  {t('admin.registered')}: {formatDate(b.created_at, lang)}
                </p>
                <p className="text-xs text-slate-600">
                  {t('admin.address')}:{' '}
                  {b.subdomain ? (
                    <span className="ltr-code" dir="ltr">
                      {b.subdomain}.{ROOT_DOMAIN}
                    </span>
                  ) : (
                    t('admin.noAddress')
                  )}
                </p>
                {limits[b.id] && (
                  <p className="text-xs text-slate-600">
                    {t('admin.users', { used: limits[b.id].used, limit: limits[b.id].max_users ?? '—' })}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" disabled={busyId === b.id} onClick={() => void changeAddress(b)}>
                  {b.subdomain ? t('admin.changeAddress') : t('admin.setAddress')}
                </Button>
                <Button variant="secondary" disabled={busyId === b.id} onClick={() => void changeEdition(b)}>
                  {b.edition === 'simple' ? t('admin.useFull') : t('admin.useSimple')}
                </Button>
                {typeof limits[b.id]?.max_users === 'number' && (
                  <Button variant="secondary" disabled={busyId === b.id} onClick={() => void changeLimit(b.id)}>
                    {t('admin.changeUserLimit')}
                  </Button>
                )}
                {b.status === 'pending_approval' && (
                  <>
                    <Button loading={busyId === b.id} onClick={() => void act(b.id, 'trial')}>
                      {t('admin.approve')}
                    </Button>
                    <Button variant="secondary" disabled={busyId === b.id} onClick={() => void act(b.id, 'rejected')}>
                      {t('admin.reject')}
                    </Button>
                  </>
                )}
                {b.status !== 'pending_approval' && b.status !== 'rejected' && (
                  <Button disabled={busyId === b.id} onClick={() => void activate(b)}>
                    {b.status === 'active' ? t('admin.renew') : t('admin.activate')}
                  </Button>
                )}
                {(b.status === 'trial' || b.status === 'active') && (
                  <Button variant="danger" loading={busyId === b.id} onClick={() => void act(b.id, 'suspended')}>
                    {t('admin.suspend')}
                  </Button>
                )}
                {b.status === 'suspended' && (
                  <Button loading={busyId === b.id} onClick={() => void act(b.id, 'trial')}>
                    {t('admin.reactivate')}
                  </Button>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
    </AppLayout>
  )
}
