import { describe, expect, it } from 'vitest'
import { daysLeft, subscriptionNotice } from './subscription'

const now = Date.parse('2027-01-10T12:00:00Z')
const at = (days: number) => new Date(now + days * 86_400_000).toISOString()

describe('subscriptionNotice', () => {
  it('says nothing with more than two weeks left, or without a subscription', () => {
    expect(subscriptionNotice({ status: 'active', ends_at: at(30), grace_days: 7 }, now)).toBeNull()
    expect(subscriptionNotice(null, now)).toBeNull()
    expect(subscriptionNotice({ status: 'expired', ends_at: at(-30), grace_days: 7 }, now)).toBeNull()
  })

  it('warns in the last two weeks, naming a trial', () => {
    expect(subscriptionNotice({ status: 'trial', ends_at: at(3), grace_days: 0 }, now)).toEqual({
      kind: 'ending',
      trial: true,
      ends: at(3),
      days: 3,
    })
    expect(subscriptionNotice({ status: 'active', ends_at: at(14), grace_days: 7 }, now)).toMatchObject({ days: 14 })
  })

  it('in the grace days, gives the date it turns read-only; after that, nothing (read-only has its own banner)', () => {
    expect(subscriptionNotice({ status: 'active', ends_at: at(-2), grace_days: 7 }, now)).toEqual({
      kind: 'grace',
      readOnlyAt: at(5),
      days: 5,
    })
    expect(subscriptionNotice({ status: 'active', ends_at: at(-8), grace_days: 7 }, now)).toBeNull()
  })

  it('counts part of a day as a day', () => {
    expect(daysLeft(new Date(now + 3_600_000).toISOString(), now)).toBe(1)
    expect(daysLeft(at(-1), now)).toBe(-1)
  })
})
