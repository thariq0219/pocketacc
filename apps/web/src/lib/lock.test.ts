import { beforeEach, describe, expect, it } from 'vitest'
import { getLockConfig, isLocked, removePasscode, setLocked, setLockMinutes, setPasscode, verifyPasscode } from './lock'

describe('screen lock', () => {
  beforeEach(() => localStorage.clear())

  it('stores only a salted hash and verifies the passcode', async () => {
    await setPasscode('u1', '4821', 5)
    const raw = localStorage.getItem('pocketacc.lock.u1') ?? ''
    expect(raw).not.toContain('4821')
    expect(getLockConfig('u1')?.minutes).toBe(5)
    expect(await verifyPasscode('u1', '4821')).toBe(true)
    expect(await verifyPasscode('u1', '4822')).toBe(false)
    expect(await verifyPasscode('u2', '4821')).toBe(false)
  })

  it('rejects passcodes that are not 4–6 digits', async () => {
    await expect(setPasscode('u1', '12', 5)).rejects.toThrow('invalid_pin')
    await expect(setPasscode('u1', '12ab', 5)).rejects.toThrow('invalid_pin')
  })

  it('keeps the locked state and timeout; removing clears both', async () => {
    await setPasscode('u1', '123456', 5)
    setLockMinutes('u1', 15)
    expect(getLockConfig('u1')?.minutes).toBe(15)
    setLocked('u1', true)
    expect(isLocked('u1')).toBe(true)
    removePasscode('u1')
    expect(isLocked('u1')).toBe(false)
    expect(getLockConfig('u1')).toBeNull()
  })
})
