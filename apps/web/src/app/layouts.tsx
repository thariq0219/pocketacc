import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { setLanguage, type Language } from '../i18n'
import { useAuth } from './AuthProvider'

export function LanguageToggle() {
  const { t, i18n } = useTranslation()
  const next: Language = i18n.language === 'ar' ? 'en' : 'ar'
  return (
    <button
      type="button"
      onClick={() => setLanguage(next)}
      className="min-h-11 rounded-lg px-3 text-sm font-medium text-slate-600 hover:bg-slate-100"
      lang={next}
    >
      {t('common.switchLanguage')}
    </button>
  )
}

function Logo() {
  const { t } = useTranslation()
  return (
    <span className="flex items-center gap-2 text-lg font-bold text-brand-700">
      <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" className="size-7" />
      {t('app.name')}
    </span>
  )
}

export function AuthLayout({ title, children }: { title: string; children: ReactNode }) {
  const { t } = useTranslation()
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex items-center justify-between px-4 py-3">
        <Logo />
        <LanguageToggle />
      </header>
      <main className="flex flex-1 items-start justify-center px-4 pb-12 pt-6 sm:items-center">
        <div className="w-full max-w-md">
          <h1 className="mb-1 text-2xl font-bold">{title}</h1>
          <p className="mb-6 text-sm text-slate-500">{t('app.tagline')}</p>
          {children}
        </div>
      </main>
    </div>
  )
}

export function AppLayout({ children }: { children: ReactNode }) {
  const { t, i18n } = useTranslation()
  const { active, memberships, profile, signOut } = useAuth()
  const name = active ? (i18n.language === 'ar' && active.name_ar) || active.name_en : null

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-2">
          <div className="flex min-w-0 items-center gap-3">
            <Link to="/">
              <Logo />
            </Link>
            {name && <span className="truncate text-sm text-slate-600">· {name}</span>}
          </div>
          <nav className="flex flex-wrap items-center justify-end gap-1">
            {profile?.is_platform_admin && (
              <Link
                to="/admin"
                className="min-h-11 content-center rounded-lg px-3 text-sm font-medium text-slate-600 hover:bg-slate-100"
              >
                {t('admin.title')}
              </Link>
            )}
            {memberships.length > 1 && (
              <Link
                to="/select-business"
                className="min-h-11 content-center rounded-lg px-3 text-sm font-medium text-slate-600 hover:bg-slate-100"
              >
                {t('business.switch')}
              </Link>
            )}
            <LanguageToggle />
            <button
              type="button"
              onClick={() => void signOut()}
              className="min-h-11 rounded-lg px-3 text-sm font-medium text-slate-600 hover:bg-slate-100"
            >
              {t('common.signOut')}
            </button>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
    </div>
  )
}
