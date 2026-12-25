/**
 * Screen lock (per user, per device). After a period without activity the app is covered by a
 * passcode screen; the session stays signed in underneath. The passcode never leaves the device:
 * only a salted PBKDF2 hash is kept in localStorage. This guards an unattended screen; it is not
 * a replacement for signing out on a shared computer.
 */
export interface LockConfig {
  salt: string
  hash: string
  minutes: number
}

export const LOCK_MINUTES = [1, 2, 5, 10, 15, 30, 60] as const
export const MAX_ATTEMPTS = 5
const PIN = /^\d{4,6}$/
const cfgKey = (userId: string) => `pocketacc.lock.${userId}`
const lockedKey = (userId: string) => `pocketacc.locked.${userId}`

const b64 = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf)))
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

export const isValidPin = (pin: string) => PIN.test(pin)

async function derive(pin: string, salt: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: 150_000 },
    key,
    256,
  )
  return b64(bits)
}

export function getLockConfig(userId: string): LockConfig | null {
  try {
    const raw = localStorage.getItem(cfgKey(userId))
    if (!raw) return null
    const c = JSON.parse(raw) as LockConfig
    return c && typeof c.hash === 'string' && typeof c.salt === 'string' && Number(c.minutes) > 0 ? c : null
  } catch {
    return null
  }
}

export async function setPasscode(userId: string, pin: string, minutes: number): Promise<void> {
  if (!isValidPin(pin)) throw new Error('invalid_pin')
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const cfg: LockConfig = { salt: b64(salt), hash: await derive(pin, salt), minutes }
  localStorage.setItem(cfgKey(userId), JSON.stringify(cfg))
  emit()
}

export function setLockMinutes(userId: string, minutes: number) {
  const c = getLockConfig(userId)
  if (!c) return
  localStorage.setItem(cfgKey(userId), JSON.stringify({ ...c, minutes }))
  emit()
}

export async function verifyPasscode(userId: string, pin: string): Promise<boolean> {
  const c = getLockConfig(userId)
  if (!c || !isValidPin(pin)) return false
  const hash = await derive(pin, unb64(c.salt))
  // Constant-time comparison of equal-length strings.
  let diff = hash.length ^ c.hash.length
  for (let i = 0; i < Math.min(hash.length, c.hash.length); i += 1) diff |= hash.charCodeAt(i) ^ c.hash.charCodeAt(i)
  return diff === 0
}

export function removePasscode(userId: string) {
  localStorage.removeItem(cfgKey(userId))
  localStorage.removeItem(lockedKey(userId))
  emit()
}

// Locked state survives a reload, so refreshing the page does not skip the passcode.
export const isLocked = (userId: string) => localStorage.getItem(lockedKey(userId)) === '1'
export function setLocked(userId: string, locked: boolean) {
  if (locked) localStorage.setItem(lockedKey(userId), '1')
  else localStorage.removeItem(lockedKey(userId))
  emit()
}

// Tiny store so the lock screen and the settings dialog stay in step.
const listeners = new Set<() => void>()
let version = 0
function emit() {
  version += 1
  listeners.forEach((l) => l())
}
export const lockStore = {
  subscribe(l: () => void) {
    listeners.add(l)
    const onStorage = (e: StorageEvent) => e.key?.startsWith('pocketacc.lock') && emit()
    window.addEventListener('storage', onStorage)
    return () => {
      listeners.delete(l)
      window.removeEventListener('storage', onStorage)
    }
  },
  snapshot: () => version,
}
