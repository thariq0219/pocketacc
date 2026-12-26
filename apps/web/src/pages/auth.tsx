import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../app/AuthProvider'
import { AuthLayout } from '../app/layouts'
import { Alert, Button, TextField } from '../components/ui'
import { toAppError } from '../data/api/errors'
import { authService } from '../data/api/services'
import { emailSchema, mobileSchema, passwordSchema } from '../domain/validation'
import type { Language } from '../i18n'
import { pendingInvite } from '../lib/invite'
import { APP_ORIGIN, hostSubdomain } from '../lib/tenantHost'

/**
 * A business address (<shop>.pocketacc.app) is for that business's team: there, only someone
 * holding an invitation creates an account. Everyone else signs up at app.pocketacc.app.
 */
const signUpHere = (invited: boolean) => !hostSubdomain() || invited || Boolean(pendingInvite())

function useErrorText() {
  const { t } = useTranslation()
  return (err: unknown) => t(`errors.${toAppError(err).key}`, { defaultValue: t('errors.generic') })
}

export function LoginPage() {
  const { t } = useTranslation()
  const errorText = useErrorText()
  const { session } = useAuth()
  const location = useLocation()
  const [email, setEmail] = useState(() => (location.state as { email?: string } | null)?.email ?? '')
  const [password, setPassword] = useState('')
  // An email link that failed (expired, or already used) comes back with error_code in the address.
  const [error, setError] = useState<string | null>(() => {
    const code = linkErrorCode(location.search, location.hash)
    return code ? t(code === 'otp_expired' ? 'auth.linkExpired' : 'auth.linkFailed') : null
  })
  const [busy, setBusy] = useState(false)

  const from = (location.state as { from?: string } | null)?.from ?? '/'
  if (session) return <Navigate to={from} replace />
  // Arrived from the sign-up confirmation link opened in another browser (no session there).
  const confirmed = from === '/onboarding' || from === '/invite'

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      await authService.signIn(email, password)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout title={t('auth.signInTitle')}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {error && <Alert>{error}</Alert>}
        {!error && confirmed && <Alert tone="success">{t('auth.confirmedSignIn')}</Alert>}
        <TextField
          label={t('common.email')}
          type="email"
          autoComplete="email"
          inputMode="email"
          ltr
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <TextField
          label={t('common.password')}
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <Button type="submit" className="w-full" loading={busy}>
          {busy ? t('auth.signingIn') : t('auth.signIn')}
        </Button>
        <div className="flex flex-wrap justify-between gap-2 text-sm">
          <Link to="/forgot-password" className="text-brand-700 hover:underline">
            {t('auth.forgotPassword')}
          </Link>
          {signUpHere(false) ? (
            <span>
              {t('auth.noAccount')}{' '}
              <Link to="/signup" className="font-semibold text-brand-700 hover:underline">
                {t('auth.createAccount')}
              </Link>
            </span>
          ) : (
            <span className="text-slate-600">
              {t('auth.teamOnly')}{' '}
              <a href={`${APP_ORIGIN}/signup`} className="font-semibold text-brand-700 hover:underline">
                {t('auth.registerElsewhere')}
              </a>
            </span>
          )}
        </div>
      </form>
    </AuthLayout>
  )
}

export function SignUpPage() {
  const { t, i18n } = useTranslation()
  const errorText = useErrorText()
  const navigate = useNavigate()
  const location = useLocation()
  // From an invitation: the invited email, so the account matches it.
  const invitedEmail = (location.state as { email?: string } | null)?.email ?? ''
  const [form, setForm] = useState({ fullName: '', email: invitedEmail, mobile: '', password: '', confirm: '' })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value })

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    const errs: Record<string, string> = {}
    if (form.fullName.trim().length < 2) errs.fullName = t('errors.required')
    const em = emailSchema.safeParse(form.email)
    if (!em.success) errs.email = t(`errors.${em.error.issues[0].message}`)
    const mob = form.mobile.trim() ? mobileSchema.safeParse(form.mobile) : null
    if (mob && !mob.success) errs.mobile = t(`errors.${mob.error.issues[0].message}`)
    if (!passwordSchema.safeParse(form.password).success) errs.password = t('errors.weak_password')
    if (form.password !== form.confirm) errs.confirm = t('auth.passwordsDontMatch')
    setErrors(errs)
    if (Object.keys(errs).length) return

    setBusy(true)
    try {
      await authService.signUp({
        email: form.email,
        password: form.password,
        fullName: form.fullName,
        mobile: mob?.success ? mob.data : undefined,
        language: i18n.language as Language,
      })
      navigate('/check-email', { state: { email: form.email.trim() } })
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  if (!signUpHere(Boolean(invitedEmail)))
    return (
      <AuthLayout title={t('auth.signUpTitle')}>
        <div className="space-y-4">
          <Alert tone="info">{t('auth.signUpTeamOnly')}</Alert>
          <a
            href={`${APP_ORIGIN}/signup`}
            className="flex min-h-11 items-center justify-center rounded-lg bg-brand-700 px-4 font-semibold text-on-brand hover:bg-brand-800"
          >
            {t('auth.registerElsewhere')}
          </a>
          <p className="text-center text-sm">
            <Link to="/login" className="text-brand-700 hover:underline">
              {t('auth.signIn')}
            </Link>
          </p>
        </div>
      </AuthLayout>
    )

  return (
    <AuthLayout title={t('auth.signUpTitle')}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {error && <Alert>{error}</Alert>}
        <TextField
          label={t('common.fullName')}
          autoComplete="name"
          value={form.fullName}
          onChange={set('fullName')}
          error={errors.fullName}
        />
        <TextField
          label={t('common.email')}
          type="email"
          autoComplete="email"
          inputMode="email"
          ltr
          value={form.email}
          onChange={set('email')}
          error={errors.email}
        />
        <TextField
          label={t('common.mobile')}
          type="tel"
          autoComplete="tel"
          inputMode="tel"
          ltr
          optional
          placeholder="+968 9123 4567"
          value={form.mobile}
          onChange={set('mobile')}
          error={errors.mobile}
        />
        <TextField
          label={t('common.password')}
          type="password"
          autoComplete="new-password"
          hint={t('auth.passwordHint')}
          value={form.password}
          onChange={set('password')}
          error={errors.password}
        />
        <TextField
          label={t('common.confirmPassword')}
          type="password"
          autoComplete="new-password"
          value={form.confirm}
          onChange={set('confirm')}
          error={errors.confirm}
        />
        <Button type="submit" className="w-full" loading={busy}>
          {t('auth.signUp')}
        </Button>
        <p className="text-sm">
          {t('auth.haveAccount')}{' '}
          <Link to="/login" className="font-semibold text-brand-700 hover:underline">
            {t('auth.signIn')}
          </Link>
        </p>
      </form>
    </AuthLayout>
  )
}

export function CheckEmailPage() {
  const { t } = useTranslation()
  const email = (useLocation().state as { email?: string } | null)?.email ?? ''
  return (
    <AuthLayout title={t('auth.checkEmailTitle')}>
      <Alert tone="info">{t('auth.checkEmailBody', { email })}</Alert>
      <Link to="/login" className="mt-6 inline-block font-semibold text-brand-700 hover:underline">
        {t('auth.signIn')}
      </Link>
    </AuthLayout>
  )
}

export function ForgotPasswordPage() {
  const { t } = useTranslation()
  const errorText = useErrorText()
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      await authService.requestPasswordReset(email)
      setSent(true) // same message whether or not the account exists (no account enumeration)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout title={t('auth.resetTitle')}>
      {sent ? (
        <Alert tone="success">{t('auth.resetSent')}</Alert>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <p className="text-sm text-slate-600">{t('auth.resetBody')}</p>
          {error && <Alert>{error}</Alert>}
          <TextField
            label={t('common.email')}
            type="email"
            autoComplete="email"
            ltr
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <Button type="submit" className="w-full" loading={busy}>
            {t('auth.sendResetLink')}
          </Button>
        </form>
      )}
      <Link to="/login" className="mt-6 inline-block text-sm text-brand-700 hover:underline">
        {t('common.back')}
      </Link>
    </AuthLayout>
  )
}

export function ResetPasswordPage() {
  const { t } = useTranslation()
  const errorText = useErrorText()
  const { session } = useAuth()
  const navigate = useNavigate()
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [busy, setBusy] = useState(false)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (!passwordSchema.safeParse(password).success) return setError(t('errors.weak_password'))
    setBusy(true)
    try {
      await authService.updatePassword(password)
      setDone(true)
      setTimeout(() => navigate('/'), 1500)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout title={t('auth.newPasswordTitle')}>
      {done ? (
        <Alert tone="success">{t('auth.passwordUpdated')}</Alert>
      ) : session === null ? (
        <Alert>{t('errors.not_authenticated')}</Alert>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          {error && <Alert>{error}</Alert>}
          <TextField
            label={t('auth.newPassword')}
            type="password"
            autoComplete="new-password"
            hint={t('auth.passwordHint')}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Button type="submit" className="w-full" loading={busy}>
            {t('auth.updatePassword')}
          </Button>
        </form>
      )}
    </AuthLayout>
  )
}

/** error_code from a Supabase email link (in the query or the hash), or null. */
function linkErrorCode(search: string, hash: string): string | null {
  return new URLSearchParams(search).get('error_code') ?? new URLSearchParams(hash.replace(/^#/, '')).get('error_code')
}
