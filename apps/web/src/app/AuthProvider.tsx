import type { Session } from '@supabase/supabase-js'
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { authService, businessService, type Membership, type Profile } from '../data/api/services'
import { setLanguage } from '../i18n'
import { clearSavedData, savedUser, saveUser } from '../lib/offline/persist'

const ACTIVE_KEY = 'pocketacc.activeBusiness'

interface AuthState {
  /** undefined while the initial session is loading */
  session: Session | null | undefined
  profile: Profile | null
  memberships: Membership[]
  membershipsLoaded: boolean
  active: Membership | null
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

  useEffect(() => {
    void authService.getSession().then(setSession)
    return authService.onChange(setSession)
  }, [])

  const userId = session?.user.id

  const apply = useCallback((uid: string, p: Profile | null, m: Membership[]) => {
    setLoaded({ userId: uid, profile: p, memberships: m })
    if (p && !localStorage.getItem('pocketacc.language')) setLanguage(p.preferred_language)
  }, [])

  /** Awaitable reload, e.g. after registering a business, before navigating. */
  const refresh = useCallback(async () => {
    if (!userId) return
    const [p, m] = await loadUserData(userId)
    apply(userId, p, m)
  }, [userId, apply])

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
    return memberships.find((m) => m.business_id === activeId) ?? (memberships.length === 1 ? memberships[0] : null)
  }, [memberships, activeId])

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
    () => ({ session, profile, memberships, membershipsLoaded, active, setActiveBusiness, refresh, signOut }),
    [session, profile, memberships, membershipsLoaded, active, setActiveBusiness, refresh, signOut],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

// oxlint-disable-next-line react/only-export-components
export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}
