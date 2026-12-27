import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../app/AuthProvider'
import { usePermissions } from '../app/business'
import { AppLayout, AuthLayout } from '../app/layouts'
import { SimpleHome } from './simpleHome'
import { statusTone } from '../components/status'
import { Alert, Badge, Button, Card, Checkbox, SelectField, Spinner, TextField } from '../components/ui'
import { toAppError } from '../data/api/errors'
import { businessService, type Membership, type Subscription } from '../data/api/services'
import { businessRegistrationSchema, type BusinessRegistrationForm } from '../domain/validation'
import { formatDate } from '../i18n/format'
import type { Language } from '../i18n'
import { useDebounced } from '../components/hooks'
import {
  APP_ORIGIN,
  businessAddress,
  hostSubdomain,
  leaveTo,
  ROOT_DOMAIN,
  suggestSubdomain,
  validSubdomain,
} from '../lib/tenantHost'
import { forgetInvite, pendingInvite, rememberInvite } from '../lib/invite'
import { useQuery } from '@tanstack/react-query'

const BUSINESS_TYPES = [
  'retail',
  'electronics',
  'mobile',
  'supermarket',
  'grocery',
  'spare_parts',
  'wholesale',
  'distributor',
  'other',
] as const

// ---------------------------------------------------------------------------
// Onboarding: register a business
// ---------------------------------------------------------------------------
export function OnboardingPage() {
  const { t } = useTranslation()
  const { profile, session, refresh, setActiveBusiness } = useAuth()
  const navigate = useNavigate()
  const [form, setForm] = useState<BusinessRegistrationForm>({
    name_en: '',
    name_ar: '',
    business_type: 'retail',
    owner_name: profile?.full_name ?? '',
    mobile: profile?.mobile ?? '',
    email: session?.user.email ?? '',
    city: '',
    line1: '',
    cr_number: '',
    vat_registered: false,
    vat_number: '',
    subdomain: '',
  })
  // The address follows the business name until the owner types one.
  const [addressTyped, setAddressTyped] = useState(false)
  const subdomain = addressTyped ? form.subdomain : suggestSubdomain(form.name_en)
  const q = useDebounced(subdomain)
  const check = useQuery({
    queryKey: ['subdomain-free', q],
    queryFn: () => businessService.subdomainFree(q),
    enabled: validSubdomain(q),
  })
  const addressStatus = !subdomain ? null : !validSubdomain(subdomain) ? 'invalid' : q === subdomain ? (check.data ?? null) : null
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const set = (k: keyof BusinessRegistrationForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm({ ...form, [k]: e.target.type === 'checkbox' ? (e.target as HTMLInputElement).checked : e.target.value })

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (hostSubdomain()) return
    const parsed = businessRegistrationSchema.safeParse({ ...form, subdomain })
    if (!parsed.success) {
      const errs: Record<string, string> = {}
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0])
        errs[key] ??= t(`errors.${issue.message}`, { defaultValue: t('errors.required') })
      }
      setErrors(errs)
      return
    }
    if (addressStatus === 'taken' || addressStatus === 'reserved') {
      setErrors({ subdomain: t(`errors.subdomain_${addressStatus}`) })
      return
    }
    setErrors({})
    const v = parsed.data
    setBusy(true)
    try {
      const id = await businessService.register({
        name_en: v.name_en,
        name_ar: v.name_ar || undefined,
        business_type: v.business_type,
        owner_name: v.owner_name,
        mobile: v.mobile,
        email: v.email,
        address: { line1: v.line1 || undefined, city: v.city || undefined },
        cr_number: v.cr_number || undefined,
        vat_registered: v.vat_registered,
        vat_number: v.vat_registered ? v.vat_number || undefined : undefined,
        country_code: 'OM',
        subdomain: v.subdomain,
      })
      setActiveBusiness(id)
      await refresh()
      navigate('/', { replace: true })
    } catch (err) {
      setError(t(`errors.${toAppError(err).key}`, { defaultValue: t('errors.generic') }))
    } finally {
      setBusy(false)
    }
  }

  // Signed up from an invitation: join that business instead of registering a new one.
  if (pendingInvite()) return <Navigate to="/invite" replace />

  return (
    <AppLayout>
      <div className="mx-auto max-w-2xl">
        <h1 className="text-2xl font-bold">{t('onboarding.title')}</h1>
        {hostSubdomain() && (
          <div className="mt-3">
            <Alert tone="info">
              {t('onboarding.registerAtApp')}{' '}
              <a href={`${APP_ORIGIN}/onboarding`} className="font-semibold underline">
                app.pocketacc.app
              </a>
            </Alert>
          </div>
        )}
        <p className="mb-6 mt-1 text-sm text-slate-500">{t('onboarding.intro')}</p>
        <Card>
          <form onSubmit={onSubmit} className="grid gap-4 sm:grid-cols-2" noValidate>
            {error && (
              <div className="sm:col-span-2">
                <Alert>{error}</Alert>
              </div>
            )}
            <TextField
              label={t('onboarding.businessNameEn')}
              value={form.name_en}
              onChange={set('name_en')}
              error={errors.name_en}
            />
            <SelectField label={t('onboarding.businessType')} value={form.business_type} onChange={set('business_type')}>
              {BUSINESS_TYPES.map((bt) => (
                <option key={bt} value={bt}>
                  {t(`onboarding.types.${bt}`)}
                </option>
              ))}
            </SelectField>
            <TextField
              label={t('onboarding.ownerName')}
              value={form.owner_name}
              onChange={set('owner_name')}
              error={errors.owner_name}
            />
            <TextField
              label={t('onboarding.businessMobile')}
              type="tel"
              inputMode="tel"
              ltr
              placeholder="+968 9123 4567"
              value={form.mobile}
              onChange={set('mobile')}
              error={errors.mobile}
            />
            <TextField
              label={t('onboarding.businessEmail')}
              type="email"
              ltr
              value={form.email}
              onChange={set('email')}
              error={errors.email}
            />
            <div className="sm:col-span-2">
              <label className="block text-sm font-medium text-slate-700" htmlFor="reg-address">
                {t('onboarding.address')}
              </label>
              <div className="mt-1 flex items-center gap-1" dir="ltr">
                <span className="text-sm text-slate-500">https://</span>
                <input
                  id="reg-address"
                  className="min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-base sm:text-sm"
                  value={subdomain}
                  maxLength={30}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={Boolean(errors.subdomain) || undefined}
                  aria-describedby="reg-address-help"
                  onChange={(e) => {
                    setAddressTyped(true)
                    setForm({ ...form, subdomain: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })
                  }}
                />
                <span className="shrink-0 text-sm text-slate-500">.{ROOT_DOMAIN}</span>
              </div>
              <p id="reg-address-help" className="mt-1 text-xs text-slate-500">
                {t('onboarding.addressHelp')}
              </p>
              {errors.subdomain ? (
                <p className="mt-1 text-sm text-red-700">{errors.subdomain}</p>
              ) : (
                addressStatus && (
                  <p className={`mt-1 text-sm ${addressStatus === 'ok' ? 'text-emerald-700' : 'text-red-700'}`} role="status">
                    {t(`settings.address.status.${addressStatus}`)}
                  </p>
                )
              )}
            </div>
            <TextField label={t('onboarding.city')} optional value={form.city} onChange={set('city')} />
            <TextField label={t('onboarding.addressLine')} optional value={form.line1} onChange={set('line1')} />
            <TextField
              label={t('onboarding.crNumber')}
              ltr
              optional
              value={form.cr_number}
              onChange={set('cr_number')}
              error={errors.cr_number}
            />
            <div className="sm:col-span-2">
              <Checkbox label={t('onboarding.vatRegistered')} checked={form.vat_registered} onChange={set('vat_registered')} />
            </div>
            {form.vat_registered && (
              <TextField
                label={t('onboarding.vatNumber')}
                ltr
                value={form.vat_number}
                onChange={set('vat_number')}
                error={errors.vat_number}
              />
            )}
            <div className="sm:col-span-2">
              <Button type="submit" className="w-full sm:w-auto" loading={busy}>
                {t('onboarding.register')}
              </Button>
            </div>
          </form>
        </Card>
      </div>
    </AppLayout>
  )
}

// ---------------------------------------------------------------------------
// Pending / rejected
// ---------------------------------------------------------------------------
export function PendingView({ membership }: { membership: Membership }) {
  const { t, i18n } = useTranslation()
  const { profile, refresh } = useAuth()
  const name = (i18n.language === 'ar' && membership.name_ar) || membership.name_en
  const rejected = membership.business_status === 'rejected'
  return (
    <AppLayout>
      <Card className="mx-auto max-w-lg text-center">
        <h1 className="text-xl font-bold">{rejected ? t('pending.rejectedTitle') : t('pending.title')}</h1>
        <p className="mt-3 text-slate-600">{t('pending.body', { name })}</p>
        <div className="mt-4">
          <Badge tone={statusTone(membership.business_status)}>{t(`business.statuses.${membership.business_status}`)}</Badge>
        </div>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          {profile?.is_platform_admin && (
            <Link
              to="/admin"
              className="inline-flex min-h-11 items-center rounded-lg bg-brand-700 px-4 text-sm font-semibold text-on-brand hover:bg-brand-800"
            >
              {t('pending.reviewAsAdmin')}
            </Link>
          )}
          <Button variant="secondary" onClick={() => void refresh()}>
            {t('pending.checkAgain')}
          </Button>
        </div>
      </Card>
    </AppLayout>
  )
}

// ---------------------------------------------------------------------------
// Select business (multi-business users)
// ---------------------------------------------------------------------------
export function SelectBusinessPage() {
  const { t, i18n } = useTranslation()
  const { memberships, setActiveBusiness, hostBusiness } = useAuth()
  const navigate = useNavigate()
  const open = (m: Membership) => {
    // At another business's address, a business opens at its own address (or the shared one).
    if (hostSubdomain() && m.business_id !== hostBusiness?.id) {
      return leaveTo(m.subdomain ? businessAddress(m.subdomain) : APP_ORIGIN)
    }
    setActiveBusiness(m.business_id)
    // On the shared address, one with its own address then moves there (AddressGuard, after syncing).
    navigate('/')
  }
  return (
    <AppLayout>
      <div className="mx-auto max-w-lg space-y-3">
        <h1 className="text-xl font-bold">{t('business.select')}</h1>
        {memberships.map((m) => (
          <button
            key={m.business_id}
            type="button"
            onClick={() => open(m)}
            className="flex min-h-16 w-full items-center justify-between rounded-xl bg-white px-4 text-start shadow-sm ring-1 ring-slate-200 hover:ring-brand-600"
          >
            <span>
              <span className="block font-semibold">{(i18n.language === 'ar' && m.name_ar) || m.name_en}</span>
              <span className="text-xs text-slate-500">{t(`business.roles.${m.role_code}`, { defaultValue: m.role_code })}</span>
            </span>
            <Badge tone={statusTone(m.business_status)}>{t(`business.statuses.${m.business_status}`)}</Badge>
          </button>
        ))}
        <Link to="/onboarding" className="inline-block pt-2 text-sm font-semibold text-brand-700 hover:underline">
          {t('business.registerAnother')}
        </Link>
      </div>
    </AppLayout>
  )
}

// ---------------------------------------------------------------------------
// Dashboard (placeholder until Phase 3/4)
// ---------------------------------------------------------------------------
export function DashboardPage({ membership }: { membership: Membership }) {
  const { t, i18n } = useTranslation()
  const { profile } = useAuth()
  const [sub, setSub] = useState<Subscription | null>(null)
  const perms = usePermissions(membership.access === 'none' ? undefined : membership.business_id)
  const simple = membership.edition === 'simple'
  const simpleHome =
    simple && membership.access !== 'none' && !['pending_approval', 'rejected'].includes(membership.business_status)
  const canOverview = !simple && (perms.data ?? []).some((p) => p === 'report.sales' || p === 'sale.view_all')
  const shortcuts: (readonly [string, string])[] = simple
    ? [
        ['/daily-sales', 'nav.dailySales'],
        ['/bills', 'nav.bills'],
        ['/suppliers', 'nav.suppliers'],
        ['/reports', 'nav.reports'],
      ]
    : [
        ['/pos', 'nav.pos'],
        ['/sales', 'nav.sales'],
        ['/products', 'nav.products'],
        ['/stock', 'nav.stock'],
        ['/purchases', 'nav.purchases'],
        ['/bills', 'nav.bills'],
      ]

  useEffect(() => {
    void businessService
      .currentSubscription(membership.business_id)
      .then(setSub)
      .catch(() => setSub(null))
  }, [membership.business_id])

  const name = (i18n.language === 'ar' && membership.name_ar) || membership.name_en
  const lang = i18n.language as Language
  return (
    <AppLayout>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold">{t('dashboard.welcome', { name: profile?.full_name || name })}</h1>
          <Badge tone={statusTone(membership.business_status)}>{t(`business.statuses.${membership.business_status}`)}</Badge>
          <Badge>{t(`business.roles.${membership.role_code}`, { defaultValue: membership.role_code })}</Badge>
        </div>
        {canOverview && (
          <Link
            to="/overview"
            className="flex min-h-14 items-center justify-between rounded-xl bg-brand-700 px-4 font-semibold text-on-brand hover:bg-brand-800"
          >
            <span>{t('dashboard.openOverview')}</span>
            <span aria-hidden className="inline-block rtl:rotate-180">
              ›
            </span>
          </Link>
        )}
        {sub && (
          <p className="text-sm text-slate-600">
            {t(sub.status === 'trial' ? 'dashboard.trialEnds' : 'dashboard.subscriptionEnds', {
              date: formatDate(sub.ends_at, lang),
            })}
          </p>
        )}
        {simpleHome ? (
          <SimpleHome />
        ) : (
          <Card>
            <h2 className="font-semibold">{name}</h2>
            <p className="mt-2 text-sm text-slate-600">{t(simple ? 'dashboard.simpleHelp' : 'dashboard.comingSoon')}</p>
            {membership.access !== 'none' && (
              <div className="mt-4 flex flex-wrap gap-2">
                {shortcuts.map(([to, key]) => (
                  <Link
                    key={to}
                    to={to}
                    className="min-h-11 content-center rounded-lg bg-brand-50 px-4 text-sm font-semibold text-brand-800 hover:bg-brand-100"
                  >
                    {t(key)}
                  </Link>
                ))}
              </div>
            )}
          </Card>
        )}
      </div>
    </AppLayout>
  )
}

// ---------------------------------------------------------------------------
// Accept invitation (/invite?token=...)
// ---------------------------------------------------------------------------
export function AcceptInvitePage() {
  const { t } = useTranslation()
  const { session, refresh, setActiveBusiness, signOut } = useAuth()
  const [params] = useSearchParams()
  const token = params.get('token') ?? pendingInvite() ?? ''
  // Remembered on the device until accepted, so creating an account first does not lose it.
  useEffect(() => {
    if (params.get('token')) rememberInvite(params.get('token')!)
  }, [params])
  const [state, setState] = useState<'working' | 'done' | 'error'>('working')
  const [error, setError] = useState('')
  const [mismatch, setMismatch] = useState(false)
  const started = useRef(false)

  useEffect(() => {
    if (!session || !token || started.current) return
    started.current = true
    businessService
      .acceptInvitation(token)
      .then(async (id) => {
        forgetInvite()
        setActiveBusiness(id)
        await refresh()
        setState('done')
      })
      .catch((err) => {
        const key = toAppError(err).key
        // A wrong account keeps the invitation for the right one; a dead invitation is dropped.
        if (key !== 'invitation_email_mismatch' && key !== 'network') forgetInvite()
        setMismatch(key === 'invitation_email_mismatch')
        setError(t(`errors.${key}`, { defaultValue: t('errors.generic') }))
        setState('error')
      })
  }, [session, token, refresh, setActiveBusiness, t])

  if (session === undefined) return <Spinner />
  if (!session) return <InviteLanding token={token} />
  return (
    <AppLayout>
      <Card className="mx-auto max-w-lg">
        <h1 className="mb-4 text-xl font-bold">{t('invite.title')}</h1>
        {!token ? <Alert>{t('errors.invitation_invalid')}</Alert> : state === 'working' && <p>{t('invite.accepting')}</p>}
        {state === 'done' && (
          <>
            <Alert tone="success">{t('invite.accepted')}</Alert>
            <Link to="/" className="mt-4 inline-block font-semibold text-brand-700">
              {t('common.continue')}
            </Link>
          </>
        )}
        {state === 'error' && <Alert>{error || t('errors.invitation_invalid')}</Alert>}
        {state === 'error' && mismatch && (
          <Button className="mt-4" variant="secondary" onClick={() => void signOut()}>
            {t('invite.switchAccount')}
          </Button>
        )}
      </Card>
    </AppLayout>
  )
}

/** Signed out: who invites you, then create an account with the invited email or sign in. */
function InviteLanding({ token }: { token: string }) {
  const { t, i18n } = useTranslation()
  const preview = useQuery({
    queryKey: ['invitation', token],
    queryFn: () => businessService.invitationPreview(token),
    enabled: Boolean(token),
  })
  const p = preview.data
  const business = p ? (i18n.language === 'ar' && p.business_ar) || p.business_en : ''
  return (
    <AuthLayout title={t('invite.title')}>
      {!token || (preview.isSuccess && (!p || p.state !== 'open')) ? (
        <Alert>{t(p?.state === 'accepted' ? 'invite.alreadyUsed' : 'errors.invitation_invalid')}</Alert>
      ) : !p ? (
        <Spinner />
      ) : (
        <div className="space-y-4">
          <p className="text-slate-700">
            {t('invite.youAreInvited', { business, role: t(`business.roles.${p.role}`, { defaultValue: p.role }) })}
          </p>
          <p className="text-sm text-slate-600">{t('invite.howTo', { email: p.email })}</p>
          <Link
            to="/signup"
            state={{ email: p.email, from: '/invite' }}
            className="flex min-h-11 w-full items-center justify-center rounded-lg bg-brand-700 px-4 font-semibold text-on-brand hover:bg-brand-800"
          >
            {t('invite.createAccount')}
          </Link>
          <Link
            to="/login"
            state={{ email: p.email, from: '/invite' }}
            className="flex min-h-11 w-full items-center justify-center rounded-lg px-4 font-semibold text-brand-700 ring-1 ring-slate-300 hover:bg-slate-50"
          >
            {t('invite.haveAccount')}
          </Link>
        </div>
      )}
    </AuthLayout>
  )
}
