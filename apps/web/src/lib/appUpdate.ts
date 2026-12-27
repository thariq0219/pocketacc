import { useSyncExternalStore } from 'react'

/**
 * A new version of the app has been downloaded by the service worker and waits to take over.
 * main.tsx reports it here (it owns the service worker registration); the UpdateBanner shows it.
 * Without this, a till left open would keep running the old version indefinitely.
 */
let apply: (() => Promise<void>) | null = null
const listeners = new Set<() => void>()

export function setUpdateReady(update: () => Promise<void>) {
  apply = update
  listeners.forEach((fn) => fn())
}

export const useUpdateReady = () =>
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => apply !== null,
    () => false,
  )

/** Switch to the new version (the page reloads). */
export const applyUpdate = () => apply?.()
