import { AppError } from '../../data/api/errors'
import { deviceService, type DeviceStatus } from '../../data/api/devices'
import { db, getMeta, setMeta } from './db'
import { notifyOffline } from './events'

/**
 * This browser as a till: registered once per business branch while online. It holds a pool of
 * invoice numbers reserved on the server, so offline sales get real, unique numbers
 * (docs/OFFLINE_SYNC.md §3). Offline selling is allowed for offline_max_hours after the last
 * contact with the server.
 */
export interface LocalDevice {
  id: string
  code: string
  business_id: string
  branch_id: string
  status: DeviceStatus
  offline_max_hours: number
  /** Unused reserved numbers, oldest first. */
  numbers: string[]
  last_online_at: string
}

export const POOL_SIZE = 50
const deviceKey = (businessId: string, branchId: string) => `device:${businessId}:${branchId}`

export const localDevice = (businessId: string, branchId: string) => getMeta<LocalDevice>(deviceKey(businessId, branchId))

/** A short name for the device list, e.g. "Chrome on Android". */
export function deviceLabel(ua = navigator.userAgent): string {
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser'
  const os = /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad/.test(ua)
      ? 'iOS'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac OS X/.test(ua)
          ? 'Mac'
          : /Linux/.test(ua)
            ? 'Linux'
            : ''
  return os ? `${browser} on ${os}` : browser
}

/**
 * Register this device for the branch if needed and top up its number pool. Numbers already
 * used by sales still waiting in the outbox are left out (the server does not know them yet).
 * A revoked device stays revoked: it is never registered again automatically.
 */
export async function prepareDevice(businessId: string, branchId: string, now = new Date()): Promise<LocalDevice> {
  const key = deviceKey(businessId, branchId)
  let device = await localDevice(businessId, branchId)
  if (!device) {
    const reg = await deviceService.register(businessId, branchId, deviceLabel())
    device = {
      id: reg.id,
      code: reg.device_code,
      business_id: businessId,
      branch_id: branchId,
      status: 'active',
      offline_max_hours: reg.offline_max_hours,
      numbers: [],
      last_online_at: now.toISOString(),
    }
    await setMeta(key, device)
  }
  if (device.status === 'revoked') return device
  const pool = await deviceService.reserveNumbers(device.id, POOL_SIZE)
  const id = device.id
  const next = await db.transaction('rw', db.meta, db.outbox, async () => {
    const used = new Set(
      (await db.outbox.where('business_id').equals(businessId).toArray())
        .filter((e) => e.state !== 'synced' && e.payload.device_id === id)
        .map((e) => e.invoice_number),
    )
    const updated: LocalDevice = {
      ...((await getMeta<LocalDevice>(key)) ?? device),
      status: pool.status,
      offline_max_hours: pool.offline_max_hours,
      numbers: pool.numbers.filter((n) => !used.has(n)),
      last_online_at: now.toISOString(),
    }
    await setMeta(key, updated)
    return updated
  })
  notifyOffline()
  return next
}

/** Hours of offline selling left, or 0 when the device must go online first. */
export function offlineHoursLeft(d: LocalDevice, now = new Date()): number {
  if (d.status !== 'active') return 0
  const left = d.offline_max_hours - (now.getTime() - Date.parse(d.last_online_at)) / 3_600_000
  return Math.max(0, left)
}

/** Why this device cannot sell offline right now (an errors.* key), or null when it can. */
export function offlineBlock(d: LocalDevice | undefined, now = new Date()): string | null {
  if (!d) return 'offline_not_ready'
  if (d.status !== 'active') return 'device_revoked'
  if (offlineHoursLeft(d, now) <= 0) return 'offline_expired'
  if (d.numbers.length === 0) return 'offline_numbers_exhausted'
  return null
}

export function assertCanSellOffline(d: LocalDevice | undefined, now = new Date()): asserts d is LocalDevice {
  const block = offlineBlock(d, now)
  if (block) throw new AppError(block)
}

export { deviceKey }

/** Every device this browser holds for the business (one per branch it sold at). */
export async function localDevices(businessId: string): Promise<LocalDevice[]> {
  const rows = await db.meta.where('key').startsWith(`device:${businessId}:`).toArray()
  return rows.map((r) => r.value as LocalDevice)
}

/**
 * A revoked browser joins again as a new device (someone who manages devices chose to). The old
 * registration stays revoked on the server; if the plan has no free place the browser is left as it
 * was and the error (device_limit_reached) is passed on.
 */
export async function reuseDevice(businessId: string, branchId: string): Promise<LocalDevice | undefined> {
  const key = deviceKey(businessId, branchId)
  const old = await localDevice(businessId, branchId)
  if (!old || old.status === 'active') return old
  await db.meta.delete(key)
  try {
    return await prepareDevice(businessId, branchId)
  } catch (e) {
    await setMeta(key, old)
    notifyOffline()
    throw e
  }
}
