import { createClient, type SupabaseClient } from '@supabase/supabase-js'

/**
 * The ONLY place supabase-js is instantiated. UI code depends on the service
 * interfaces in ./services.ts, never on this client (docs/SYSTEM_ARCHITECTURE.md §4).
 */
const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined

export const isBackendConfigured = Boolean(url && key)

if (key && /^(sb_secret_|eyJ[^.]+\.eyJ[^.]*cm9sZSI6InNlcnZpY2Vfcm9sZS)/.test(key)) {
  // Defence in depth: refuse to run with a secret/service-role key in the browser.
  throw new Error('A secret Supabase key must never be used in the frontend.')
}

export const supabase: SupabaseClient = createClient(url ?? 'http://localhost', key ?? 'missing', {
  auth: {
    flowType: 'pkce',
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
})
