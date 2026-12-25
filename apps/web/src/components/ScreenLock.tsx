import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../app/AuthProvider'
import {
  getLockConfig,
  isLocked,
  isValidPin,
  LOCK_MINUTES,
  lockStore,
  MAX_ATTEMPTS,
  removePasscode,
  setLocked,
  setLockMinutes,
  setPasscode,
  verifyPasscode,
} from '../lib/lock'
import { normalizeDigits } from '../domain/money'
import { Alert, Button, Modal, SelectField, TextField } from './ui'

const ACTIVITY = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const

function useLockState(userId: string) {
  useSyncExternalStore(lockStore.subscribe, lockStore.snapshot)
  return { config: userId ? getLockConfig(userId) : null, locked: userId ? isLocked(userId) : false }
}

/**
 * Covers the app with a passcode screen after the chosen idle time (only when the user has set
 * a passcode on this device). Mounted once, around all signed-in pages.
 */
export function ScreenLockGate() {
  const { session } = useAuth()
  const userId = session?.user.id ?? ''
  const { config, locked } = useLockState(userId)
  const last = useRef(0)

  useEffect(() => {
    if (!userId || !config) return
    last.current = Date.now()
    const touch = () => {
      last.current = Date.now()
    }
    const check = () => {
      if (!isLocked(userId) && Date.now() - last.current >= config.minutes * 60_000) setLocked(userId, true)
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') check()
    }
    ACTIVITY.forEach((e) => window.addEventListener(e, touch, { passive: true }))
    document.addEventListener('visibilitychange', onVisible)
    const timer = setInterval(check, 10_000)
    return () => {
      ACTIVITY.forEach((e) => window.removeEventListener(e, touch))
      document.removeEventListener('visibilitychange', onVisible)
      clearInterval(timer)
    }
  }, [userId, config])

  if (!userId || !config || !locked) return null
  return <LockScreen userId={userId} />
}

function LockScreen({ userId }: { userId: string }) {
  const { t } = useTranslation()
  const { profile, signOut } = useAuth()
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [attempts, setAttempts] = useState(0)
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    const ok = await verifyPasscode(userId, normalizeDigits(pin))
    setBusy(false)
    setPin('')
    if (ok) {
      setLocked(userId, false)
      return
    }
    const n = attempts + 1
    setAttempts(n)
    if (n >= MAX_ATTEMPTS) {
      // Too many wrong passcodes: sign out; the passcode must be set again after signing in.
      removePasscode(userId)
      await signOut()
      return
    }
    setError(t('lock.wrong', { left: MAX_ATTEMPTS - n }))
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="lock-title"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/95 p-4"
    >
      <form onSubmit={(e) => void submit(e)} className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-6 shadow-xl" noValidate>
        <div className="text-center">
          <div className="text-4xl" aria-hidden="true">
            🔒
          </div>
          <h2 id="lock-title" className="mt-2 text-lg font-semibold">
            {t('lock.title')}
          </h2>
          {profile?.full_name && <p className="text-sm text-slate-600">{profile.full_name}</p>}
        </div>
        <TextField
          label={t('lock.passcode')}
          type="password"
          inputMode="numeric"
          autoComplete="off"
          autoFocus
          maxLength={6}
          value={pin}
          error={error}
          onChange={(e) => {
            setPin(normalizeDigits(e.target.value).replace(/\D/g, ''))
            setError('')
          }}
          ltr
        />
        <Button type="submit" className="w-full" loading={busy} disabled={pin.length < 4}>
          {t('lock.unlock')}
        </Button>
        <button type="button" className="w-full text-sm text-slate-600 underline" onClick={() => void signOut()}>
          {t('lock.signOutInstead')}
        </button>
      </form>
    </div>
  )
}

/** Header button: set up the passcode, change the timeout, lock now or remove it. */
export function ScreenLockButton() {
  const { t } = useTranslation()
  const { session } = useAuth()
  const userId = session?.user.id ?? ''
  const { config } = useLockState(userId)
  const [open, setOpen] = useState(false)
  if (!userId) return null
  return (
    <>
      {config && (
        <button
          type="button"
          onClick={() => setLocked(userId, true)}
          className="min-h-11 rounded-lg px-3 text-sm font-medium text-slate-600 hover:bg-slate-100"
          title={t('lock.lockNow')}
        >
          <span aria-hidden="true">🔒</span>
          <span className="sr-only">{t('lock.lockNow')}</span>
        </button>
      )}
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="min-h-11 rounded-lg px-3 text-sm font-medium text-slate-600 hover:bg-slate-100"
      >
        {t('lock.settings')}
      </button>
      {open && <LockSettings userId={userId} onClose={() => setOpen(false)} />}
    </>
  )
}

function LockSettings({ userId, onClose }: { userId: string; onClose: () => void }) {
  const { t } = useTranslation()
  const { config } = useLockState(userId)
  const [pin, setPin] = useState('')
  const [pin2, setPin2] = useState('')
  const [current, setCurrent] = useState('')
  const [minutes, setMinutes] = useState(config?.minutes ?? 5)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const digits = (v: string) => normalizeDigits(v).replace(/\D/g, '').slice(0, 6)

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setError('')
    if (config && !(pin || current)) {
      setLockMinutes(userId, minutes)
      return onClose()
    }
    if (config && !(await verifyPasscode(userId, current))) return setError(t('lock.currentWrong'))
    if (!isValidPin(pin)) return setError(t('lock.pinRule'))
    if (pin !== pin2) return setError(t('lock.mismatch'))
    setBusy(true)
    await setPasscode(userId, pin, minutes)
    setBusy(false)
    onClose()
  }

  const remove = async () => {
    setError('')
    if (!(await verifyPasscode(userId, current))) return setError(t('lock.currentWrong'))
    removePasscode(userId)
    onClose()
  }

  return (
    <Modal open title={t('lock.settingsTitle')} onClose={onClose}>
      <form onSubmit={(e) => void save(e)} className="space-y-4" noValidate>
        <p className="text-sm text-slate-600">{t('lock.help')}</p>
        <SelectField label={t('lock.after')} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
          {LOCK_MINUTES.map((m) => (
            <option key={m} value={m}>
              {t('lock.minutes', { n: m })}
            </option>
          ))}
        </SelectField>
        {config && (
          <TextField
            label={t('lock.current')}
            type="password"
            inputMode="numeric"
            autoComplete="off"
            value={current}
            onChange={(e) => setCurrent(digits(e.target.value))}
            ltr
          />
        )}
        <TextField
          label={config ? t('lock.newPasscode') : t('lock.passcode')}
          hint={t('lock.pinRule')}
          optional={Boolean(config)}
          type="password"
          inputMode="numeric"
          autoComplete="off"
          value={pin}
          onChange={(e) => setPin(digits(e.target.value))}
          ltr
        />
        <TextField
          label={t('lock.repeat')}
          optional={Boolean(config)}
          type="password"
          inputMode="numeric"
          autoComplete="off"
          value={pin2}
          onChange={(e) => setPin2(digits(e.target.value))}
          ltr
        />
        {error && <Alert>{error}</Alert>}
        <div className="flex flex-wrap justify-between gap-2">
          {config ? (
            <Button type="button" variant="ghost" onClick={() => void remove()}>
              {t('lock.remove')}
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" loading={busy}>
              {t('common.save')}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  )
}
