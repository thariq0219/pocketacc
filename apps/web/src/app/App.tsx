import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { Alert, Spinner } from '../components/ui'
import { isBackendConfigured } from '../data/api/supabaseClient'
import { AdminBusinessesPage } from '../pages/admin'
import { CheckEmailPage, ForgotPasswordPage, LoginPage, ResetPasswordPage, SignUpPage } from '../pages/auth'
import { AcceptInvitePage, DashboardPage, OnboardingPage, PendingView, SelectBusinessPage } from '../pages/business'
import { AuthProvider, useAuth } from './AuthProvider'

/** Requires a session; while loading shows a spinner. */
function RequireAuth({ children }: { children: ReactNode }) {
  const { session, membershipsLoaded } = useAuth()
  const location = useLocation()
  if (session === undefined) return <Spinner />
  if (!session) return <Navigate to="/login" replace state={{ from: location.pathname }} />
  if (!membershipsLoaded) return <Spinner />
  return <>{children}</>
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
    <BrowserRouter basename={import.meta.env.BASE_URL}>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignUpPage />} />
          <Route path="/check-email" element={<CheckEmailPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          <Route path="/invite" element={<AcceptInvitePage />} />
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
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  )
}
