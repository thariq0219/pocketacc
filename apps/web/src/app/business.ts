import { useQuery, type QueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { catalogService } from '../data/api/catalog'
import { purchasingService } from '../data/api/purchasing'
import { salesService } from '../data/api/sales'
import { businessService, type Membership } from '../data/api/services'
import type { Language } from '../i18n'
import { arabicDocs } from '../domain/receipt'
import { useAuth } from './AuthProvider'

/**
 * Active-business context for Phase 3+ pages. Permission checks here only shape the UI:
 * the database enforces the same rules (RLS + SECURITY DEFINER RPCs) on every call.
 */
export interface BusinessContext {
  membership: Membership
  businessId: string
  readOnly: boolean
  can: (perm: string) => boolean
  canWrite: (perm: string) => boolean
  permissionsLoaded: boolean
  currency: { code: string; decimals: number }
}

export const OMR = { code: 'OMR', decimals: 3 }

export function useBusiness(): BusinessContext {
  const { active } = useAuth()
  if (!active) throw new Error('useBusiness requires an active business')
  const businessId = active.business_id
  const perms = useQuery({
    queryKey: ['permissions', businessId],
    queryFn: () => businessService.myPermissions(businessId),
    staleTime: 5 * 60_000,
  })
  const set = new Set(perms.data ?? [])
  const readOnly = active.access !== 'full'
  return {
    membership: active,
    businessId,
    readOnly,
    can: (p) => set.has(p),
    canWrite: (p) => !readOnly && set.has(p),
    permissionsLoaded: perms.isSuccess,
    currency: OMR,
  }
}

/** Optional variant for components rendered outside business pages (e.g. the nav). */
export function usePermissions(businessId: string | undefined) {
  return useQuery({
    queryKey: ['permissions', businessId],
    queryFn: () => businessService.myPermissions(businessId!),
    enabled: Boolean(businessId),
    staleTime: 5 * 60_000,
  })
}

const masterStale = 60_000

export const useUnits = (businessId: string) =>
  useQuery({ queryKey: ['units', businessId], queryFn: () => catalogService.units(businessId), staleTime: masterStale })
export const useCategories = (businessId: string) =>
  useQuery({ queryKey: ['categories', businessId], queryFn: () => catalogService.categories(businessId), staleTime: masterStale })
export const useBrands = (businessId: string) =>
  useQuery({ queryKey: ['brands', businessId], queryFn: () => catalogService.brands(businessId), staleTime: masterStale })
export const useBranches = (businessId: string) =>
  useQuery({ queryKey: ['branches', businessId], queryFn: () => catalogService.branches(businessId), staleTime: masterStale })
export const useTaxes = (businessId: string) =>
  useQuery({ queryKey: ['taxes', businessId], queryFn: () => catalogService.taxes(businessId), staleTime: masterStale })
export const useSuppliers = (businessId: string) =>
  useQuery({
    queryKey: ['suppliers', businessId],
    queryFn: () => purchasingService.suppliers(businessId),
    staleTime: masterStale,
  })

/** Pick the Arabic or English name for display. */
export function useLocalName() {
  const { i18n } = useTranslation()
  const lang = i18n.language as Language
  return (en: string | null | undefined, ar: string | null | undefined) => (lang === 'ar' && ar) || en || ''
}

export const useBusinessProfile = (businessId: string) =>
  useQuery({
    queryKey: ['business-profile', businessId],
    queryFn: () => salesService.business(businessId),
    staleTime: masterStale,
  })

/** Arabic on documents is on for this business: show the Arabic name and text fields. */
export function useArabicDocs(): boolean {
  const { businessId } = useBusiness()
  return arabicDocs(useBusinessProfile(businessId).data?.settings)
}

/** The business logo as a data URL (null when none is set). Cached for the session. */
export function useBusinessLogo(businessId: string) {
  const profile = useBusinessProfile(businessId)
  const path = (profile.data?.settings?.logo_path as string | null | undefined) ?? null
  const logo = useQuery({
    queryKey: ['business-logo', path],
    queryFn: () => salesService.logoDataUrl(path!),
    enabled: Boolean(path),
    staleTime: Infinity,
  })
  return { logo: path ? (logo.data ?? null) : null, loading: Boolean(path) && logo.isPending }
}

/**
 * Everything that shows stock quantities. Call after any action that moves stock (sale, void,
 * purchase, return, adjustment) so no screen keeps showing the old quantity.
 */
export function refreshStock(qc: QueryClient, businessId: string) {
  return Promise.all(
    [
      ['products', businessId],
      ['product'],
      ['stock', businessId],
      ['valuation', businessId],
      ['movements'],
      ['picker', businessId],
      ['owner-dashboard', businessId],
    ].map((queryKey) => qc.invalidateQueries({ queryKey })),
  )
}
