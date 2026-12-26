import { QueryClientProvider } from '@tanstack/react-query'
import { Suspense, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { Alert, Spinner } from '../components/ui'
import { isBackendConfigured } from '../data/api/supabaseClient'
import { AdminBusinessesPage } from '../pages/admin'
import { CheckEmailPage, ForgotPasswordPage, LoginPage, ResetPasswordPage, SignUpPage } from '../pages/auth'
import { AcceptInvitePage, DashboardPage, OnboardingPage, PendingView, SelectBusinessPage } from '../pages/business'
import { AuthProvider, useAuth } from './AuthProvider'
import * as Pages from './lazyPages'
import { ScreenLockGate } from '../components/ScreenLock'
import { OfflineRunner } from '../components/OfflineSync'
import { AddressGuard } from '../components/AddressGuard'
import { pendingInvite } from '../lib/invite'
import { queryClient } from './queryClient'

/** Signed in + approved business + page loaded lazily. */
const biz = (page: ReactNode) => (
  <RequireAuth>
    <RequireBusiness>{page}</RequireBusiness>
  </RequireAuth>
)

/** Requires a session; while loading shows a spinner. */
function RequireAuth({ children }: { children: ReactNode }) {
  const { session, membershipsLoaded } = useAuth()
  const location = useLocation()
  if (session === undefined) return <Spinner />
  if (!session) return <Navigate to="/login" replace state={{ from: location.pathname }} />
  if (!membershipsLoaded) return <Spinner />
  return <>{children}</>
}

/** Requires an approved business (trial / active / suspended-read-only) for Phase 3+ pages. */
function RequireBusiness({ children }: { children: ReactNode }) {
  const { active } = useAuth()
  if (
    !active ||
    active.access === 'none' ||
    active.business_status === 'pending_approval' ||
    active.business_status === 'rejected'
  )
    return <Navigate to="/" replace />
  return <Suspense fallback={<Spinner />}>{children}</Suspense>
}

function RequireAdmin({ children }: { children: ReactNode }) {
  const { profile } = useAuth()
  // UI gate only; the database rejects non-admins regardless (admin_set_business_status, RLS).
  if (!profile?.is_platform_admin) return <Navigate to="/" replace />
  return <>{children}</>
}

/** Decide where a signed-in user lands. */
function Home() {
  const { memberships, active, profile } = useAuth()
  // An invitation opened before signing up / in: finish joining first.
  if (pendingInvite()) return <Navigate to="/invite" replace />
  if (memberships.length === 0) return <Navigate to={profile?.is_platform_admin ? '/admin' : '/onboarding'} replace />
  if (!active) return <Navigate to="/select-business" replace />
  if (active.business_status === 'pending_approval' || active.business_status === 'rejected') {
    return <PendingView membership={active} />
  }
  return <DashboardPage membership={active} />
}

function ConfigMissing() {
  const { t } = useTranslation()
  return (
    <div className="mx-auto max-w-lg p-6">
      <Alert>{t('errors.generic')} (VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY)</Alert>
    </div>
  )
}

export default function App() {
  if (!isBackendConfigured) return <ConfigMissing />
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter basename={import.meta.env.BASE_URL}>
        <AuthProvider>
          <AddressGuard>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/signup" element={<SignUpPage />} />
              <Route path="/check-email" element={<CheckEmailPage />} />
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
              <Route path="/reset-password" element={<ResetPasswordPage />} />
              <Route path="/invite" element={<AcceptInvitePage />} />
              <Route
                path="/i/:token"
                element={
                  <Suspense fallback={<Spinner />}>
                    <Pages.PublicInvoicePage />
                  </Suspense>
                }
              />
              <Route
                path="/"
                element={
                  <RequireAuth>
                    <Home />
                  </RequireAuth>
                }
              />
              <Route
                path="/onboarding"
                element={
                  <RequireAuth>
                    <OnboardingPage />
                  </RequireAuth>
                }
              />
              <Route
                path="/select-business"
                element={
                  <RequireAuth>
                    <SelectBusinessPage />
                  </RequireAuth>
                }
              />
              <Route
                path="/admin"
                element={
                  <RequireAuth>
                    <RequireAdmin>
                      <AdminBusinessesPage />
                    </RequireAdmin>
                  </RequireAuth>
                }
              />
              <Route path="/products" element={biz(<Pages.ProductsPage />)} />
              <Route path="/products/new" element={biz(<Pages.ProductEditorPage />)} />
              <Route path="/products/catalog" element={biz(<Pages.CatalogMastersPage />)} />
              <Route path="/products/import" element={biz(<Pages.ImportPage />)} />
              <Route path="/products/labels" element={biz(<Pages.LabelsPage />)} />
              <Route path="/products/:id" element={biz(<Pages.ProductEditorPage />)} />
              <Route path="/stock" element={biz(<Pages.StockPage />)} />
              <Route path="/stock/adjust" element={biz(<Pages.AdjustmentPage />)} />
              <Route path="/stock/movements/:productId" element={biz(<Pages.MovementsPage />)} />
              <Route path="/suppliers" element={biz(<Pages.SuppliersPage />)} />
              <Route path="/suppliers/:id/statement" element={biz(<Pages.SupplierStatementPage />)} />
              <Route path="/purchases" element={biz(<Pages.PurchasesPage />)} />
              <Route path="/purchases/new" element={biz(<Pages.PurchaseEditorPage />)} />
              <Route path="/purchases/orders" element={biz(<Pages.PurchaseOrdersPage />)} />
              <Route path="/purchases/orders/new" element={biz(<Pages.PurchaseOrderEditorPage />)} />
              <Route path="/purchases/orders/:id" element={biz(<Pages.PurchaseOrderEditorPage />)} />
              <Route path="/purchases/:id" element={biz(<Pages.PurchaseEditorPage />)} />
              <Route path="/overview" element={biz(<Pages.OverviewPage />)} />
              <Route path="/pos" element={biz(<Pages.PosPage />)} />
              <Route path="/pos/drawer" element={biz(<Pages.CashDrawerPage />)} />
              <Route path="/invoice/new" element={biz(<Pages.SalesInvoicePage />)} />
              <Route path="/sales" element={biz(<Pages.SalesPage />)} />
              <Route path="/sales/:id" element={biz(<Pages.SaleDetailPage />)} />
              <Route path="/proformas" element={biz(<Pages.ProformasPage />)} />
              <Route path="/proformas/new" element={biz(<Pages.ProformaEditorPage />)} />
              <Route path="/proformas/:id" element={biz(<Pages.ProformaEditorPage />)} />
              <Route path="/customers" element={biz(<Pages.CustomersPage />)} />
              <Route path="/customers/:id" element={biz(<Pages.CustomerAccountPage />)} />
              <Route path="/sync" element={biz(<Pages.SyncCenterPage />)} />
              <Route path="/reports" element={biz(<Pages.ReportsPage />)} />
              <Route path="/daily-sales" element={biz(<Pages.DailySalesPage />)} />
              <Route path="/bills" element={biz(<Pages.BillsPage />)} />
              <Route path="/team" element={biz(<Pages.TeamPage />)} />
              <Route path="/settings" element={biz(<Pages.SettingsPage />)} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </AddressGuard>
          <ScreenLockGate />
          <OfflineRunner />
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  )
}
