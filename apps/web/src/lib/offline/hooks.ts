import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { toAppError } from '../../data/api/errors'
import { catalogInfo, refreshCatalog, type CatalogInfo } from './catalog'
import type { OutboxEntry } from './db'
import { localDevice, localDevices, prepareDevice, type LocalDevice } from './device'
import { subscribeOffline } from './events'
import { listOutbox } from './sync'

const onlineNow = () => navigator.onLine

function subscribeOnline(fn: () => void) {
  window.addEventListener('online', fn)
  window.addEventListener('offline', fn)
  return () => {
    window.removeEventListener('online', fn)
    window.removeEventListener('offline', fn)
  }
}

/** The browser's connection flag (a hint: a request can still fail while "online"). */
export const useOnline = () => useSyncExternalStore(subscribeOnline, onlineNow, () => true)

/** Re-read some offline data whenever the outbox or device changes (`load` must be memoised). */
function useOfflineValue<T>(load: () => Promise<T>): T | undefined {
  const [value, setValue] = useState<T>()
  useEffect(() => {
    let alive = true
    const read = () => void load().then((v) => alive && setValue(v))
    read()
    const off = subscribeOffline(read)
    return () => {
      alive = false
      off()
    }
  }, [load])
  return value
}

const none: OutboxEntry[] = []

export function useOutbox(businessId: string | undefined): OutboxEntry[] {
  const load = useCallback(() => (businessId ? listOutbox(businessId) : Promise.resolve(none)), [businessId])
  return useOfflineValue(load) ?? none
}

export function useLocalDevice(businessId: string, branchId: string | undefined): LocalDevice | undefined {
  const load = useCallback(
    () => (branchId ? localDevice(businessId, branchId) : Promise.resolve(undefined)),
    [businessId, branchId],
  )
  return useOfflineValue(load)
}

export function useCatalogInfo(businessId: string): CatalogInfo | undefined {
  const load = useCallback(() => catalogInfo(businessId), [businessId])
  return useOfflineValue(load)
}

/**
 * Keep this till ready to sell offline: while online, register the device for the branch,
 * top up its invoice numbers and refresh the catalog copy. Failures only matter offline,
 * so they are reported, never thrown.
 */
export function useOfflinePrep(businessId: string, branchId: string | undefined, enabled: boolean) {
  const online = useOnline()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!enabled || !online || !branchId) return
    let alive = true
    Promise.all([prepareDevice(businessId, branchId), refreshCatalog(businessId)])
      .then(() => alive && setError(''))
      .catch((e: unknown) => alive && setError(toAppError(e).key))
    return () => {
      alive = false
    }
  }, [businessId, branchId, enabled, online])
  return error
}

/**
 * Registers this browser as one of the business's devices (once) and reports why it could not,
 * e.g. device_limit_reached. Screens that sell use it so every selling device counts.
 */
export function useDeviceRegistration(businessId: string, branchId: string | undefined, enabled: boolean) {
  const online = useOnline()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!enabled || !online || !branchId) return
    let alive = true
    prepareDevice(businessId, branchId)
      .then(() => alive && setError(''))
      .catch((e: unknown) => alive && setError(toAppError(e).key))
    return () => {
      alive = false
    }
  }, [businessId, branchId, enabled, online])
  return error
}

const noDevices: LocalDevice[] = []

export function useLocalDevices(businessId: string): LocalDevice[] {
  const load = useCallback(() => localDevices(businessId), [businessId])
  return useOfflineValue(load) ?? noDevices
}
