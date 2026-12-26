/** Tiny change feed so screens re-read the outbox / device after the sync engine writes. */
const listeners = new Set<() => void>()

export function subscribeOffline(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function notifyOffline() {
  for (const fn of listeners) fn()
}
