import en from '../../i18n/en'

/**
 * Map backend errors to translation keys under `errors.*`.
 * Database business rules raise `app_error:<key>` (see app.raise_app_error).
 */
// Every key that has a translation under errors.* is a known, user-facing error.
const KNOWN = new Set(Object.keys(en.errors))

export class AppError extends Error {
  readonly key: string

  constructor(key: string, message?: string) {
    super(message ?? key)
    this.key = key
    this.name = 'AppError'
  }
}

export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err
  const e = err as { message?: string; code?: string; name?: string; status?: number } | null
  const message = e?.message ?? ''

  const m = /app_error:([a-z_]+)/.exec(message)
  if (m) return new AppError(KNOWN.has(m[1]) ? m[1] : 'generic', message)

  if (e?.code && KNOWN.has(e.code)) return new AppError(e.code, message)
  // Postgres: insufficient privilege / RLS check failed, and unique violations on direct table writes
  if (e?.code === '42501' || /row-level security/i.test(message)) return new AppError('forbidden', message)
  if (e?.code === '23505') return new AppError('duplicate_name', message)
  if (/invalid login credentials/i.test(message)) return new AppError('invalid_credentials', message)
  if (/email not confirmed/i.test(message)) return new AppError('email_not_confirmed', message)
  if (e?.name === 'TypeError' && /fetch|network/i.test(message)) return new AppError('network', message)
  // Sign-up and password emails that the mail service could not send (a 500 from Supabase Auth).
  if (/error sending .*email/i.test(message)) return new AppError('email_send_failed', message)
  // supabase-js uses AuthRetryableFetchError for no response (status 0) and for server errors (5xx).
  if (e?.name === 'AuthRetryableFetchError') return new AppError((e.status ?? 0) >= 500 ? 'server_error' : 'network', message)
  // supabase-js reports a failed fetch as a plain error object: "TypeError: Failed to fetch" etc.
  if (/^(TypeError|AbortError)\b|failed to fetch|networkerror|load failed|fetch failed/i.test(message))
    return new AppError('network', message)

  return new AppError('generic', message)
}

/** True when the request never reached the server (offline, DNS, dropped connection). */
export const isNetworkError = (err: unknown) => toAppError(err).key === 'network'
