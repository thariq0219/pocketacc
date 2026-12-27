import { describe, expect, it } from 'vitest'
import { toAppError } from './errors'

describe('toAppError', () => {
  it('maps database business-rule errors', () => {
    expect(toAppError({ message: 'app_error:duplicate_cr' }).key).toBe('duplicate_cr')
  })
  it('hides unknown database error keys behind a generic message', () => {
    expect(toAppError({ message: 'app_error:something_internal' }).key).toBe('generic')
  })
  it('maps Supabase Auth error codes', () => {
    expect(toAppError({ code: 'invalid_credentials', message: 'Invalid login credentials' }).key).toBe('invalid_credentials')
    expect(toAppError({ code: 'weak_password', message: 'x' }).key).toBe('weak_password')
  })
  it('maps network failures', () => {
    expect(toAppError(new TypeError('Failed to fetch')).key).toBe('network')
    expect(toAppError({ message: 'TypeError: Failed to fetch', code: '' }).key).toBe('network')
    expect(toAppError({ message: 'app_error:forbidden' }).key).not.toBe('network')
  })
  it('never leaks raw SQL errors as keys', () => {
    expect(toAppError({ message: 'relation "x" does not exist' }).key).toBe('generic')
  })
})

describe('auth server errors', () => {
  it('tells a server error and a failed email apart from no connection', () => {
    const retry = (status: number, message = 'x') =>
      Object.assign(new Error(message), { name: 'AuthRetryableFetchError', status })
    expect(toAppError(retry(0, 'Failed to fetch')).key).toBe('network')
    expect(toAppError(retry(500, '{}')).key).toBe('server_error')
    expect(toAppError(retry(500, 'Error sending confirmation email')).key).toBe('email_send_failed')
    expect(toAppError({ message: 'Error sending recovery email' }).key).toBe('email_send_failed')
  })
})
