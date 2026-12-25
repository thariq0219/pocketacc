/**
 * Map backend errors to translation keys under `errors.*`.
 * Database business rules raise `app_error:<key>` (see app.raise_app_error).
 */
const KNOWN = new Set([
  'invalid_credentials',
  'email_not_confirmed',
  'weak_password',
  'user_already_exists',
  'over_email_send_rate_limit',
  'not_authenticated',
  'forbidden',
  'registration_limit',
  'unsupported_country',
  'duplicate_cr',
  'duplicate_vat',
  'duplicate_business',
  'invalid_business_data',
  'invitation_invalid',
  'invitation_email_mismatch',
  'already_member',
  'role_escalation',
  'last_owner',
  'user_limit_reached',
  'branch_limit_reached',
  'needs_subscription',
  'invalid_email',
])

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
  const e = err as { message?: string; code?: string; name?: string } | null
  const message = e?.message ?? ''

  const m = /app_error:([a-z_]+)/.exec(message)
  if (m) return new AppError(KNOWN.has(m[1]) ? m[1] : 'generic', message)

  if (e?.code && KNOWN.has(e.code)) return new AppError(e.code, message)
  if (/invalid login credentials/i.test(message)) return new AppError('invalid_credentials', message)
  if (/email not confirmed/i.test(message)) return new AppError('email_not_confirmed', message)
  if (e?.name === 'TypeError' && /fetch|network/i.test(message)) return new AppError('network', message)
  if (e?.name === 'AuthRetryableFetchError') return new AppError('network', message)

  return new AppError('generic', message)
}
