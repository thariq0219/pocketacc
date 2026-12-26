import type { Session } from '@supabase/supabase-js'
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { authService, businessService, type Membership, type Profile } from '../data/api/services'
import { ARABIC_UI, setLanguage } from '../i18n'
import { clearSavedData, savedUser, saveUser } from '../lib/offline/persist'
import { publicService, type HostBusiness } from '../data/api/public'
import { hostSubdomain } from '../lib/tenantHost'

const ACTIVE_KEY = 'pocketacc.activeBusiness'
const HOST_KEY = 'pocketacc.hostBusiness'

/** Last known business of this address, so the branded sign-in page also shows offline. */
function savedHostBusiness(): HostBusiness | null {
  try {
    return JSON.parse(localStorage.getItem(HOST_KEY) ?? 'null') as HostBusiness | null
  } catch {
    return null
  }
}

interface AuthState {
  /** undefined while the initial session is loading */
  session: Session | null | undefined
  profile: Profile | null
  memberships: Membership[]
  membershipsLoaded: boolean
  active: Membership | null
  /** The business of this address (<name>.pocketacc.app), for branding; null elsewhere. */
  hostBusiness: HostBusiness | null
  /** This address was replaced: the business now lives at <movedTo>.pocketacc.app. */
  movedTo: string | null
  setActiveBusiness: (id: string) => void
  refresh: () => Promise<void>
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthState | null>(null)

/** Profile and memberships; offline, the copy saved at the last successful load. */
async function loadUserData(userId: string): Promise<[Profile | null, Membership[]]> {
  try {
    const [p, m] = await Promise.all([businessService.myProfile(userId), businessService.myMemberships()])
    void saveUser(userId, { profile: p, memberships: m })
    return [p, m]
  } catch (e) {
    const saved = await savedUser(userId).catch(() => undefined)
    if (saved) return [saved.profile, saved.memberships]
    throw e
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  // Data is tagged with the user it was loaded for, so a sign-out/sign-in never shows stale data.
  const [loaded, setLoaded] = useState<{ userId: string; profile: Profile | null; memberships: Membership[] } | null>(null)
  const [activeId, setActiveId] = useState<string | null>(() => localStorage.getItem(ACTIVE_KEY))
  const [subdomain] = useState(() => hostSubdomain())
  const [hostBusiness, setHostBusiness] = useState<HostBusiness | null>(() => (subdomain ? savedHostBusiness() : null))
  const [movedTo, setMovedTo] = useState<string | null>(null)
  // Bumped when the window regains focus and every 5 minutes, so an address change made by the
  // platform admin reaches every open device without a reload.
  const [recheck, setRecheck] = useState(0)

  useEffect(() => {
    const bump = () => document.visibilityState === 'visible' && setRecheck((n) => n + 1)
    const timer = window.setInterval(bump, 5 * 60_000)
    window.addEventListener('focus', bump)
    document.addEventListener('visibilitychange', bump)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', bump)
      document.removeEventListener('visibilitychange', bump)
    }
  }, [])

  useEffect(() => {
    if (!subdomain) return
    let cancelled = false
    publicService
      .businessBySubdomain(subdomain)
      .then((b) => {
        if (cancelled) return
        if (b && 'moved_to' in b) {
          setMovedTo(b.moved_to)
          setHostBusiness(null)
          localStorage.removeItem(HOST_KEY)
          return
        }
        setMovedTo(null)
        setHostBusiness(b)
        if (b) localStorage.setItem(HOST_KEY, JSON.stringify(b))
        else localStorage.removeItem(HOST_KEY)
      })
      .catch(() => undefined) // offline: keep the saved one
    return () => {
      cancelled = true
    }
  }, [subdomain, recheck])

  useEffect(() => {
    void authService.getSession().then(setSession)
    return authService.onChange(setSession)
  }, [])

  const userId = session?.user.id

  const apply = useCallback((uid: string, p: Profile | null, m: Membership[]) => {
    setLoaded({ userId: uid, profile: p, memberships: m })
    if (ARABIC_UI && p && !localStorage.getItem('pocketacc.language')) setLanguage(p.preferred_language)
  }, [])

  /** Awaitable reload, e.g. after registering a business, before navigating. */
  const refresh = useCallback(async () => {
    if (!userId) return
    const [p, m] = await loadUserData(userId)
    apply(userId, p, m)
  }, [userId, apply])

  // Later checks keep what is shown when offline (loadUserData falls back to the saved copy).
  useEffect(() => {
    if (!userId || recheck === 0) return
    let cancelled = false
    loadUserData(userId)
      .then(([p, m]) => !cancelled && apply(userId, p, m))
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [recheck, userId, apply])

  // Initial load per signed-in user; ignores responses that arrive after a user switch.
  useEffect(() => {
    if (!userId) return
    let cancelled = false
    loadUserData(userId)
      .then(([p, m]) => !cancelled && apply(userId, p, m))
      .catch(() => !cancelled && apply(userId, null, []))
    return () => {
      cancelled = true
    }
  }, [userId, apply])

  const current = loaded && loaded.userId === userId ? loaded : null
  const profile = current?.profile ?? null
  const memberships = useMemo(() => current?.memberships ?? [], [current])
  const membershipsLoaded = current !== null

  const active = useMemo(() => {
    if (memberships.length === 0) return null
    // On a business's own address, that business comes first (when the user belongs to it).
    const fromHost = hostBusiness && memberships.find((m) => m.business_id === hostBusiness.id)
    if (fromHost) return fromHost
    return memberships.find((m) => m.business_id === activeId) ?? (memberships.length === 1 ? memberships[0] : null)
  }, [memberships, activeId, hostBusiness])

  const setActiveBusiness = useCallback((id: string) => {
    localStorage.setItem(ACTIVE_KEY, id)
    setActiveId(id)
  }, [])

  const signOut = useCallback(async () => {
    await authService.signOut()
    await clearSavedData().catch(() => undefined)
    localStorage.removeItem(ACTIVE_KEY)
    setActiveId(null)
  }, [])

  const value = useMemo<AuthState>(
    () => ({
      session,
      profile,
      memberships,
      membershipsLoaded,
      active,
      hostBusiness,
      movedTo,
      setActiveBusiness,
      refresh,
      signOut,
    }),
    [session, profile, memberships, membershipsLoaded, active, hostBusiness, movedTo, setActiveBusiness, refresh, signOut],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

// oxlint-disable-next-line react/only-export-components
export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}
