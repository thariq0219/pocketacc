import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../app/AuthProvider'
import { AppLayout } from '../app/layouts'
import { Alert, Badge, Button, Card, Modal, SelectField, Spinner, TextField } from '../components/ui'
import { toAppError } from '../data/api/errors'
import {
  adminService,
  type AdminBusinessRow,
  type AdminOverviewRow,
  type BusinessStatus,
  type Edition,
} from '../data/api/services'
import { daysLeft, WARN_DAYS } from '../domain/subscription'
import { emailSchema, mobileSchema } from '../domain/validation'
import { LIMIT_KEYS, LIMIT_MAX, limitChanges, parseLimit, type LimitKey } from '../domain/limits'
import { formatDate } from '../i18n/format'
import type { Language } from '../i18n'
import { statusTone } from '../components/status'
import { salesService } from '../data/api/sales'
import { APP_ORIGIN, businessAddress, ROOT_DOMAIN, validSubdomain } from '../lib/tenantHost'

type Filter = BusinessStatus | 'all' | 'expiring'
const FILTERS: Filter[] = ['pending_approval', 'expiring', 'trial', 'active', 'suspended', 'rejected', 'all']
const EDITIONS: Edition[] = ['full', 'simple', 'restaurant']

/** Needs the admin soon: ends within two weeks, in its grace days, or ended while still open. */
function expiring(o: AdminOverviewRow | undefined, status: BusinessStatus): boolean {
  if (!o || (status !== 'trial' && status !== 'active')) return false
  if (o.state === 'grace' || o.state === 'expired') return true
  return (o.state === 'trial' || o.state === 'active') && !!o.ends_at && daysLeft(o.ends_at) <= WARN_DAYS
}

const inviteLink = (token: string) => `${APP_ORIGIN}/invite?token=${token}`

/** Super Admin: review registrations. Every action is re-authorized by admin_set_business_status. */
export function AdminBusinessesPage() {
  const { t, i18n } = useTranslation()
  const { refresh: refreshMemberships } = useAuth()
  const lang = i18n.language as Language
  const [filter, setFilter] = useState<Filter>('pending_approval')
  // Results are tagged with the filter and a reload counter; anything else shows the spinner.
  const [version, setVersion] = useState(0)
  const [result, setResult] = useState<{ key: string; rows: AdminBusinessRow[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  // After approving or activating: a ready-made email to the owner.
  const [told, setTold] = useState<{ b: AdminBusinessRow; kind: 'approved' | 'activated' | 'extended'; ends?: string } | null>(
    null,
  )
  const [subs, setSubs] = useState<Record<string, AdminOverviewRow>>({})
  const [editLimits, setEditLimits] = useState<{ b: AdminBusinessRow; o: AdminOverviewRow } | null>(null)
  const [creating, setCreating] = useState(false)
  const [created, setCreated] = useState<{ name: string; owner: string; email: string; token: string } | null>(null)
  const key = `${filter}:${version}`
  const rows = result?.key === key ? result.rows : null

  useEffect(() => {
    let cancelled = false
    const overview = adminService
      .overview()
      .then((l) => {
        const map = Object.fromEntries(l.map((x) => [x.business_id, x]))
        if (!cancelled) setSubs(map)
        return map
      })
      .catch(() => ({}) as Record<string, AdminOverviewRow>)
    adminService
      .listBusinesses(filter === 'all' || filter === 'expiring' ? undefined : filter)
      .then(async (r) => {
        if (filter !== 'expiring') return r
        const map = await overview
        return r.filter((b) => expiring(map[b.id], b.status))
      })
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

  async function extendTrial(b: AdminBusinessRow) {
    const input = window.prompt(t('admin.extendPrompt'), '14')
    if (input === null) return
    const days = Number(input)
    if (!Number.isInteger(days) || days < 1 || days > 365) return setError(t('errors.invalid_trial_days'))
    setBusyId(b.id)
    setError(null)
    try {
      const ends = await adminService.extendTrial(b.id, days)
      setTold({ b, kind: 'extended', ends })
      await refreshMemberships()
      load()
    } catch (err) {
      setError(t(`errors.${toAppError(err).key}`, { defaultValue: t('errors.generic') }))
    } finally {
      setBusyId(null)
    }
  }

  /** The subscription in one line: plan, end date, days left, and usage against limits. */
  function subscriptionLine(o: AdminOverviewRow) {
    if (o.state === 'none' || !o.ends_at) return t('admin.sub.none')
    const left = daysLeft(o.ends_at)
    const parts = [
      t(`admin.sub.states.${o.state}`),
      o.plan_name ?? o.plan_code ?? '',
      t('admin.sub.ends', { date: formatDate(o.ends_at, lang) }),
      left >= 0 ? t('admin.sub.daysLeft', { days: left }) : t('admin.sub.daysAgo', { days: -left }),
    ]
    return parts.filter(Boolean).join(' · ')
  }

  function usageLine(o: AdminOverviewRow) {
    const of = (used: number, max: number | null) => `${used}/${max ?? '—'}`
    return [
      t('admin.sub.users', { n: of(o.users_used, o.max_users) }),
      t('admin.sub.branches', { n: of(o.branches_used, o.max_branches) }),
      t('admin.sub.devices', { n: of(o.devices_used, o.max_devices) }),
      o.last_activity ? t('admin.sub.lastActivity', { date: formatDate(o.last_activity, lang) }) : t('admin.sub.noActivity'),
    ].join(' · ')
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

  async function changeEdition(b: AdminBusinessRow, next: Edition) {
    if (next === (b.edition ?? 'full')) return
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

  function inviteEmail(c: NonNullable<typeof created>) {
    const values = { name: c.name, owner: c.owner, link: inviteLink(c.token) }
    const subject = t('admin.mail.invitedSubject', values)
    const body = t('admin.mail.invitedBody', values)
    return `mailto:${encodeURIComponent(c.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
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
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">{t('admin.title')}</h1>
        <Button onClick={() => setCreating(true)}>{t('admin.create.open')}</Button>
      </div>
      <Counts subs={subs} />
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
            {f === 'all' ? t('admin.filterAll') : f === 'expiring' ? t('admin.filterExpiring') : t(`business.statuses.${f}`)}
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
            <span>
              {t(`admin.mail.${told.kind}Done`, {
                name: told.b.name_en,
                date: told.ends ? formatDate(told.ends, lang) : '',
              })}{' '}
            </span>
            <a className="font-semibold underline" href={ownerEmail(told)}>
              {t('admin.mail.send', { email: told.b.email })}
            </a>
          </Alert>
        </div>
      )}
      {created && (
        <div className="mb-4">
          <Alert tone="success">
            <p>{t('admin.create.done', { name: created.name, email: created.email })}</p>
            <p className="mt-2 break-all">
              <span className="ltr-code" dir="ltr">
                {inviteLink(created.token)}
              </span>
            </p>
            <p className="mt-2 flex flex-wrap gap-3">
              <button
                type="button"
                className="font-semibold underline"
                onClick={() => void navigator.clipboard?.writeText(inviteLink(created.token))}
              >
                {t('admin.create.copy')}
              </button>
              <a className="font-semibold underline" href={inviteEmail(created)}>
                {t('admin.mail.send', { email: created.email })}
              </a>
            </p>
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
                  <Badge tone={b.edition === 'simple' ? 'amber' : b.edition === 'restaurant' ? 'sky' : 'slate'}>
                    {t(`admin.editions.${b.edition ?? 'full'}`)}
                  </Badge>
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
                {subs[b.id] && (
                  <>
                    <p className="text-xs text-slate-600">
                      {subs[b.id].state === 'grace' || subs[b.id].state === 'expired' ? (
                        <span className="font-semibold text-amber-700">{subscriptionLine(subs[b.id])}</span>
                      ) : (
                        subscriptionLine(subs[b.id])
                      )}
                    </p>
                    <p className="text-xs text-slate-600">{usageLine(subs[b.id])}</p>
                  </>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" disabled={busyId === b.id} onClick={() => void changeAddress(b)}>
                  {b.subdomain ? t('admin.changeAddress') : t('admin.setAddress')}
                </Button>
                <select
                  aria-label={t('admin.create.edition')}
                  className="min-h-11 rounded-lg border border-slate-300 bg-white px-2 text-sm"
                  disabled={busyId === b.id}
                  value={b.edition ?? 'full'}
                  onChange={(e) => void changeEdition(b, e.target.value as Edition)}
                >
                  {EDITIONS.map((ed) => (
                    <option key={ed} value={ed}>
                      {t(`admin.editions.${ed}`)}
                    </option>
                  ))}
                </select>
                {subs[b.id] && subs[b.id].state !== 'none' && (
                  <Button variant="secondary" disabled={busyId === b.id} onClick={() => setEditLimits({ b, o: subs[b.id] })}>
                    {t('admin.limits.open')}
                  </Button>
                )}
                {subs[b.id]?.subscription_status === 'trial' && b.status === 'trial' && (
                  <Button variant="secondary" disabled={busyId === b.id} onClick={() => void extendTrial(b)}>
                    {t('admin.extendTrial')}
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
      {editLimits && (
        <LimitsModal
          row={editLimits.b}
          current={editLimits.o}
          onClose={() => setEditLimits(null)}
          onSaved={() => {
            setEditLimits(null)
            load()
          }}
        />
      )}
      {creating && (
        <CreateBusinessModal
          onClose={() => setCreating(false)}
          onCreated={(c) => {
            setCreating(false)
            setCreated(c)
            setTold(null)
            setFilter('trial')
            load()
          }}
        />
      )}
    </AppLayout>
  )
}

/** How many businesses are in each subscription state, and how many end within two weeks. */
function Counts({ subs }: { subs: Record<string, AdminOverviewRow> }) {
  const { t } = useTranslation()
  const list = Object.values(subs)
  if (list.length === 0) return null
  const count = (s: AdminOverviewRow['state']) => list.filter((o) => o.state === s).length
  const soon = list.filter(
    (o) => (o.state === 'trial' || o.state === 'active') && !!o.ends_at && daysLeft(o.ends_at) <= WARN_DAYS,
  ).length
  const items: [string, number, 'slate' | 'amber'][] = [
    [t('admin.sub.states.trial'), count('trial'), 'slate'],
    [t('admin.sub.states.active'), count('active'), 'slate'],
    [t('admin.sub.endingSoon'), soon, soon ? 'amber' : 'slate'],
    [t('admin.sub.states.grace'), count('grace'), count('grace') ? 'amber' : 'slate'],
    [t('admin.sub.states.expired'), count('expired'), 'slate'],
  ]
  return (
    <div className="mb-4 flex flex-wrap gap-2" aria-label={t('admin.sub.summary')}>
      {items.map(([label, n, tone]) => (
        <Badge key={label} tone={tone}>
          {label}: {n}
        </Badge>
      ))}
    </div>
  )
}

function LimitsModal({
  row,
  current,
  onClose,
  onSaved,
}: {
  row: AdminBusinessRow
  current: AdminOverviewRow
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const now: Record<LimitKey, number | null> = {
    users: current.max_users,
    branches: current.max_branches,
    devices: current.max_devices,
  }
  const used: Record<LimitKey, number> = {
    users: current.users_used,
    branches: current.branches_used,
    devices: current.devices_used,
  }
  const [text, setText] = useState<Record<LimitKey, string>>({
    users: String(now.users ?? 5),
    branches: String(now.branches ?? 1),
    devices: String(now.devices ?? 2),
  })
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  // Lowering a limit asks once more, showing exactly what goes down.
  const [confirming, setConfirming] = useState(false)

  const parsed = Object.fromEntries(LIMIT_KEYS.map((k) => [k, parseLimit(k, text[k])])) as Record<LimitKey, number | null>
  const valid = LIMIT_KEYS.every((k) => parsed[k] !== null)
  const changes = valid ? limitChanges(now, parsed as Record<LimitKey, number>, used) : []
  const lowered = changes.filter((c) => c.lowered)

  async function save() {
    if (!valid) return setError(t('errors.invalid_limits'))
    if (lowered.length > 0 && !confirming) return setConfirming(true)
    setSaving(true)
    setError(null)
    try {
      await adminService.setLimits(row.id, parsed.users!, parsed.branches!, parsed.devices!)
      onSaved()
    } catch (err) {
      setError(t(`errors.${toAppError(err).key}`, { defaultValue: t('errors.generic') }))
      setSaving(false)
      setConfirming(false)
    }
  }

  const changeLine = (c: (typeof changes)[number]) =>
    `${t(`admin.limits.names.${c.key}`)}: ${c.from ?? '—'} → ${c.to}` +
    (c.belowUse ? ` ${t('admin.limits.belowUse', { used: c.used })}` : '')

  return (
    <Modal open title={t('admin.limits.title', { name: row.name_en })} onClose={onClose}>
      {error && <Alert>{error}</Alert>}
      <p className="text-sm text-slate-600">{t('admin.limits.hint')}</p>
      <div className="divide-y divide-slate-100 rounded-lg ring-1 ring-slate-200">
        {LIMIT_KEYS.map((k) => (
          <div key={k} className="flex flex-wrap items-center gap-3 p-3">
            <div className="min-w-0 flex-1">
              <div className="font-semibold">{t(`admin.limits.names.${k}`)}</div>
              <div className="text-xs text-slate-600">
                {t('admin.limits.status', { used: used[k], limit: now[k] ?? '—', max: LIMIT_MAX[k] })}
              </div>
            </div>
            <input
              aria-label={t(`admin.limits.names.${k}`)}
              inputMode="numeric"
              disabled={confirming}
              value={text[k]}
              onChange={(e) => setText({ ...text, [k]: e.target.value })}
              className={`min-h-11 w-24 rounded-lg border px-3 text-end tabular-nums ${
                parsed[k] === null ? 'border-red-500' : 'border-slate-300'
              }`}
            />
          </div>
        ))}
      </div>
      <div className="text-sm" role="status">
        <span className="font-semibold">{t('admin.limits.changes')}:</span>{' '}
        {changes.length === 0 ? t('admin.limits.noChanges') : changes.map(changeLine).join(' · ')}
      </div>
      {confirming && (
        <Alert tone="warning">
          <div className="font-semibold">{t('admin.limits.lowerTitle')}</div>
          <ul className="list-disc ps-5">
            {lowered.map((c) => (
              <li key={c.key}>{changeLine(c)}</li>
            ))}
          </ul>
          <div className="mt-1">{t('admin.limits.lowerHelp')}</div>
        </Alert>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={confirming ? () => setConfirming(false) : onClose}>
          {confirming ? t('common.back') : t('common.cancel')}
        </Button>
        <Button
          variant={confirming ? 'danger' : 'primary'}
          loading={saving}
          disabled={valid && changes.length === 0}
          onClick={() => void save()}
        >
          {confirming ? t('admin.limits.confirmLower') : t('common.save')}
        </Button>
      </div>
    </Modal>
  )
}

/** The admin registers a business for a customer; the owner joins through the invitation link. */
function CreateBusinessModal({
  onClose,
  onCreated,
}: {
  onClose: () => void
  onCreated: (c: { name: string; owner: string; email: string; token: string }) => void
}) {
  const { t } = useTranslation()
  const [form, setForm] = useState({ name_en: '', owner_name: '', mobile: '', email: '', subdomain: '' })
  const [edition, setEdition] = useState<Edition>('full')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }))

  async function save() {
    const name = form.name_en.trim()
    const owner = form.owner_name.trim()
    if (name.length < 2 || owner.length < 2) return setError(t('admin.create.required'))
    const mobile = mobileSchema.safeParse(form.mobile)
    if (!mobile.success) return setError(t('errors.invalid_mobile'))
    const email = emailSchema.safeParse(form.email)
    if (!email.success) return setError(t('errors.invalid_email'))
    const subdomain = form.subdomain.trim().toLowerCase()
    if (subdomain && !validSubdomain(subdomain)) return setError(t('errors.invalid_subdomain'))
    setSaving(true)
    setError(null)
    try {
      const r = await adminService.createBusiness({
        name_en: name,
        owner_name: owner,
        mobile: mobile.data,
        email: email.data.toLowerCase(),
        subdomain: subdomain || undefined,
        edition,
      })
      onCreated({ name, owner, email: email.data.toLowerCase(), token: r.token })
    } catch (err) {
      setError(t(`errors.${toAppError(err).key}`, { defaultValue: t('errors.generic') }))
      setSaving(false)
    }
  }

  return (
    <Modal open title={t('admin.create.title')} onClose={onClose}>
      {error && <Alert>{error}</Alert>}
      <p className="text-sm text-slate-600">{t('admin.create.hint')}</p>
      <TextField label={t('admin.create.name')} value={form.name_en} onChange={set('name_en')} />
      <TextField label={t('admin.create.owner')} value={form.owner_name} onChange={set('owner_name')} />
      <TextField label={t('admin.create.mobile')} inputMode="tel" dir="ltr" value={form.mobile} onChange={set('mobile')} />
      <TextField label={t('admin.create.email')} type="email" dir="ltr" value={form.email} onChange={set('email')} />
      <TextField
        label={t('admin.create.address', { domain: ROOT_DOMAIN })}
        optional
        dir="ltr"
        value={form.subdomain}
        onChange={set('subdomain')}
      />
      <SelectField label={t('admin.create.edition')} value={edition} onChange={(e) => setEdition(e.target.value as Edition)}>
        {EDITIONS.map((ed) => (
          <option key={ed} value={ed}>
            {t(`admin.editions.${ed}`)}
          </option>
        ))}
      </SelectField>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button loading={saving} onClick={() => void save()}>
          {t('admin.create.submit')}
        </Button>
      </div>
    </Modal>
  )
}
