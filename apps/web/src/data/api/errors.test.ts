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
