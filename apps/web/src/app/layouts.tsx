import { useSyncExternalStore, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, NavLink, useLocation } from 'react-router-dom'
import { ARABIC_UI, setLanguage, type Language } from '../i18n'
import { useState } from 'react'
import { Modal } from '../components/ui'
import { ACCENTS, setAppearance, storedAccent, storedMode, type Accent, type Mode } from './theme'
import { useAuth } from './AuthProvider'
import { SubscriptionBanner } from '../components/SubscriptionBanner'
import { useBusinessLogo, usePermissions } from './business'
import { ScreenLockButton } from '../components/ScreenLock'
import { SyncBadge } from '../components/OfflineSync'
import { useQuery } from '@tanstack/react-query'
import { salesService } from '../data/api/sales'
import type { HostBusiness } from '../data/api/public'
import { splitForPhone, type NavItem } from '../lib/phoneNav'
import { ROOT_DOMAIN } from '../lib/tenantHost'

const GUIDE_URL = `https://${ROOT_DOMAIN}/guide`

export function LanguageToggle() {
  const { t, i18n } = useTranslation()
  const next: Language = i18n.language === 'ar' ? 'en' : 'ar'
  if (!ARABIC_UI) return null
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

/** Accent colour + light/dark mode for this device. */
export function AppearanceButton() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [accent, setAccent] = useState<Accent>(storedAccent)
  const [mode, setMode] = useState<Mode>(storedMode)
  const choose = (a: Accent, m: Mode) => {
    setAccent(a)
    setMode(m)
    setAppearance(a, m)
  }
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="min-h-11 rounded-lg px-3 text-sm font-medium text-slate-600 hover:bg-slate-100"
      >
        {t('appearance.title')}
      </button>
      <Modal open={open} title={t('appearance.title')} onClose={() => setOpen(false)}>
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-slate-700">{t('appearance.accent')}</legend>
          <div className="flex flex-wrap gap-3">
            {(Object.keys(ACCENTS) as Accent[]).map((a) => (
              <label key={a} className="flex cursor-pointer flex-col items-center gap-1 text-xs text-slate-600">
                <input type="radio" name="accent" className="sr-only" checked={accent === a} onChange={() => choose(a, mode)} />
                <span
                  className={`size-10 rounded-full ring-offset-2 ${accent === a ? 'ring-2 ring-slate-900' : 'ring-1 ring-slate-300'}`}
                  style={{ background: ACCENTS[a][700] }}
                  aria-hidden
                />
                {t(`appearance.accents.${a}`)}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-slate-700">{t('appearance.mode')}</legend>
          <div className="flex flex-wrap gap-2">
            {(['light', 'dark', 'system'] as Mode[]).map((m) => (
              <label
                key={m}
                className={`flex min-h-11 cursor-pointer items-center rounded-lg px-4 text-sm font-medium ring-1 ${
                  mode === m ? 'bg-brand-50 text-brand-800 ring-brand-600' : 'text-slate-700 ring-slate-300'
                }`}
              >
                <input type="radio" name="mode" className="sr-only" checked={mode === m} onChange={() => choose(accent, m)} />
                {t(`appearance.modes.${m}`)}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="min-h-11 rounded-lg bg-brand-700 px-4 text-sm font-semibold text-on-brand hover:bg-brand-800"
          >
            {t('common.close')}
          </button>
        </div>
      </Modal>
    </>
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
  const { t, i18n } = useTranslation()
  const { hostBusiness } = useAuth()
  const shopName = hostBusiness ? (i18n.language === 'ar' && hostBusiness.name_ar) || hostBusiness.name_en : null
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex items-center justify-between px-4 py-3">
        {/* On a business's own address (bliss.pocketacc.app) the page wears that business's brand. */}
        {hostBusiness ? <HostMark business={hostBusiness} name={shopName ?? ''} /> : <Logo />}
        <div className="flex items-center gap-1">
          <AppearanceButton />
          <LanguageToggle />
        </div>
      </header>
      <main className="flex flex-1 items-start justify-center px-4 pb-12 pt-6 sm:items-center">
        <div className="w-full max-w-md">
          <h1 className="mb-1 text-2xl font-bold">{title}</h1>
          <p className="mb-6 text-sm text-slate-500">{shopName ? t('auth.atShop', { name: shopName }) : t('app.tagline')}</p>
          {children}
        </div>
      </main>
    </div>
  )
}

/** Logo and name of the business whose address this is (logos in the branding folder are public). */
function HostMark({ business, name }: { business: HostBusiness; name: string }) {
  const logo = useQuery({
    queryKey: ['business-logo', business.logo_path],
    queryFn: () => salesService.logoDataUrl(business.logo_path!),
    enabled: Boolean(business.logo_path),
    staleTime: Infinity,
  })
  return (
    <div className="flex min-w-0 items-center gap-2">
      {logo.data && <img src={logo.data} alt="" className="h-9 max-w-28 shrink-0 rounded object-contain" />}
      <span className="truncate text-lg font-semibold text-slate-800">{name}</span>
    </div>
  )
}

/** Main sections, shown only for an approved business and only what the role may use (UI only; RLS enforces). */
function useNavItems(): { items: NavItem[]; simple: boolean } | null {
  const { t } = useTranslation()
  const { active } = useAuth()
  const usable = active && active.access !== 'none' && !['pending_approval', 'rejected'].includes(active.business_status)
  const perms = usePermissions(usable ? active.business_id : undefined)
  if (!usable || !perms.data) return null
  const granted = perms.data
  const has = (...p: string[]) => p.some((x) => granted.includes(x))
  // Simple accounts: typed daily sales and bills only (no till, stock or customer accounts).
  const full = active.edition !== 'simple'
  const items = [
    { to: '/', label: t('nav.dashboard'), show: true, end: true },
    { to: '/overview', label: t('nav.overview'), show: full && has('report.sales', 'sale.view_all'), end: false },
    { to: '/pos', label: t('nav.pos'), show: full && has('sale.create'), end: false },
    { to: '/sales', label: t('nav.sales'), show: full && has('sale.view_all', 'sale.view_own'), end: false },
    { to: '/daily-sales', label: t('nav.dailySales'), show: !full && has('sale.daily_totals'), end: false },
    { to: '/bills', label: t('nav.bills'), show: has('purchase.write'), end: false },
    { to: '/reports', label: t('nav.reports'), show: has('report.sales', 'sale.view_all', 'report.financial'), end: false },
    { to: '/products', label: t('nav.products'), show: full && has('product.read'), end: false },
    { to: '/stock', label: t('nav.stock'), show: full && has('product.read'), end: false },
    { to: '/purchases', label: t('nav.purchases'), show: full && has('purchase.receive', 'purchase.write'), end: false },
    { to: '/suppliers', label: t('nav.suppliers'), show: has('supplier.write', 'purchase.write'), end: false },
    { to: '/customers', label: t('nav.customers'), show: full && has('customer.write'), end: false },
    { to: '/team', label: t('nav.team'), show: has('user.manage'), end: false },
    {
      to: '/settings',
      label: t('nav.settings'),
      show: has('business.settings', 'settings.print', 'settings.numbering'),
      end: false,
    },
  ]
    .filter((i) => i.show)
    .map(({ to, label, end }) => ({ to, label, end }))
  return { items, simple: !full }
}

const PHONE_QUERY = '(max-width: 767px)'
/** True on a phone-sized screen (follows rotation and resizing). */
function usePhone(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      if (typeof matchMedia === 'undefined') return () => undefined
      const q = matchMedia(PHONE_QUERY)
      q.addEventListener('change', onChange)
      return () => q.removeEventListener('change', onChange)
    },
    () => typeof matchMedia !== 'undefined' && matchMedia(PHONE_QUERY).matches,
    () => false,
  )
}

function BusinessNav({ items }: { items: NavItem[] }) {
  const { t } = useTranslation()
  return (
    <nav className="border-t border-slate-100" aria-label={t('nav.main')}>
      <div className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4">
        {items.map((i) => (
          <NavLink
            key={i.to}
            to={i.to}
            end={i.end}
            className={({ isActive }) =>
              `min-h-11 shrink-0 content-center border-b-2 px-3 text-sm font-medium ${
                isActive ? 'border-brand-700 text-brand-800' : 'border-transparent text-slate-600 hover:text-slate-900'
              }`
            }
          >
            {i.label}
          </NavLink>
        ))}
      </div>
    </nav>
  )
}

/** Phones: the few screens used every day along the bottom; the rest, and account options, under More. */
function PhoneTabs({ tabs, more, extra }: { tabs: NavItem[]; more: NavItem[]; extra: ReactNode }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const { pathname } = useLocation()
  const inMore = more.some((i) => pathname === i.to || pathname.startsWith(`${i.to}/`))
  const tab = (active: boolean) =>
    `flex min-h-14 flex-1 flex-col items-center justify-center px-1 text-xs font-semibold ${
      active ? 'text-brand-800' : 'text-slate-500'
    }`
  return (
    <>
      <nav
        className="no-print fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)]"
        aria-label={t('nav.main')}
      >
        <div className="flex">
          {tabs.map((i) => (
            <NavLink key={i.to} to={i.to} end={i.end} className={({ isActive }) => tab(isActive)}>
              {({ isActive }) => (
                <>
                  <span aria-hidden className={`mb-1 h-1 w-8 rounded-full ${isActive ? 'bg-brand-700' : 'bg-transparent'}`} />
                  {i.label}
                </>
              )}
            </NavLink>
          ))}
          <button type="button" className={tab(inMore)} aria-haspopup="dialog" onClick={() => setOpen(true)}>
            <span aria-hidden className={`mb-1 h-1 w-8 rounded-full ${inMore ? 'bg-brand-700' : 'bg-transparent'}`} />
            {t('nav.more')}
          </button>
        </div>
      </nav>
      <Modal open={open} title={t('nav.more')} onClose={() => setOpen(false)}>
        {more.length > 0 && (
          <div className="grid grid-cols-2 gap-2">
            {more.map((i) => (
              <NavLink
                key={i.to}
                to={i.to}
                end={i.end}
                onClick={() => setOpen(false)}
                className="flex min-h-12 items-center rounded-lg bg-slate-50 px-3 text-sm font-semibold text-slate-800 ring-1 ring-slate-200"
              >
                {i.label}
              </NavLink>
            ))}
          </div>
        )}
        <div className="flex flex-wrap gap-1 border-t border-slate-100 pt-3">{extra}</div>
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="min-h-11 rounded-lg bg-brand-700 px-4 text-sm font-semibold text-on-brand hover:bg-brand-800"
          >
            {t('common.close')}
          </button>
        </div>
      </Modal>
    </>
  )
}

/** The business's own logo next to its name (nothing while loading or when none is set). */
function BusinessMark({ businessId }: { businessId: string }) {
  const { logo } = useBusinessLogo(businessId)
  if (!logo) return null
  return <img src={logo} alt="" className="h-8 max-w-24 shrink-0 rounded object-contain" />
}

export function AppLayout({ children }: { children: ReactNode }) {
  const { t, i18n } = useTranslation()
  const { active, memberships, profile, signOut } = useAuth()
  const name = active ? (i18n.language === 'ar' && active.name_ar) || active.name_en : null
  const nav = useNavItems()
  const phone = usePhone() && nav !== null
  const split = nav ? splitForPhone(nav.items, nav.simple) : null

  // Account options: in the header on larger screens, under More on a phone.
  const accountLinks = (
    <>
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
    </>
  )
  const accountButtons = (
    <>
      <a
        href={GUIDE_URL}
        target="_blank"
        rel="noopener"
        className="min-h-11 content-center rounded-lg px-3 text-sm font-medium text-slate-600 hover:bg-slate-100"
      >
        {t('common.help')}
      </a>
      <AppearanceButton />
      <LanguageToggle />
      <button
        type="button"
        onClick={() => void signOut()}
        className="min-h-11 rounded-lg px-3 text-sm font-medium text-slate-600 hover:bg-slate-100"
      >
        {t('common.signOut')}
      </button>
    </>
  )

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-2">
          <div className="flex min-w-0 items-center gap-3">
            {/* The shop's own brand; PocketAcc appears only in the footer. */}
            <Link to="/" className="flex min-w-0 items-center gap-2">
              {active ? <BusinessMark businessId={active.business_id} /> : <Logo />}
              {name && <span className="truncate font-semibold text-slate-800">{name}</span>}
            </Link>
          </div>
          <nav className="flex flex-wrap items-center justify-end gap-1">
            {!phone && accountLinks}
            {active && <SyncBadge businessId={active.business_id} />}
            <ScreenLockButton />
            {!phone && accountButtons}
          </nav>
        </div>
        {nav && !phone && <BusinessNav items={nav.items} />}
      </header>
      {phone && split && (
        <PhoneTabs
          tabs={split.tabs}
          more={split.more}
          extra={
            <>
              {accountLinks}
              {accountButtons}
            </>
          }
        />
      )}
      <main className={`mx-auto max-w-6xl px-4 py-6 ${phone ? 'pb-24' : ''}`}>
        <SubscriptionBanner />
        {children}
      </main>
      <footer className="no-print pb-6 text-center text-xs text-slate-400">{t('receipt.poweredBy')}</footer>
    </div>
  )
}
