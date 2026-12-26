import { isNetworkError, toAppError } from '../../data/api/errors'
import { salesService, type SaleInput, type SaleResult } from '../../data/api/sales'
import { db, getMeta, setMeta, type OutboxEntry } from './db'
import { assertCanSellOffline, deviceKey, type LocalDevice } from './device'
import { notifyOffline } from './events'

/**
 * Outbox and sync engine (docs/OFFLINE_SYNC.md §4). A sale made offline is written together
 * with the use of its invoice number in ONE transaction, so it can never be lost or numbered
 * twice. The engine sends it with the same id and idempotency key until the server confirms;
 * the server applies a key once, so retries never sell twice or move stock twice.
 */

export interface OfflineSaleResult extends SaleResult {
  offline: true
}

/** Queue a completed sale. Calling again with the same sale id returns the queued entry. */
export async function queueOfflineSale(
  input: SaleInput,
  opts: { grand_total: string; change: string; user_id: string; now?: Date },
): Promise<OfflineSaleResult> {
  const now = opts.now ?? new Date()
  const key = deviceKey(input.business_id, input.branch_id)
  const entry = await db.transaction('rw', db.meta, db.outbox, async () => {
    const existing = await db.outbox.get(input.id)
    if (existing) return existing
    const device = await getMeta<LocalDevice>(key)
    assertCanSellOffline(device, now)
    const [number, ...rest] = device.numbers
    await setMeta(key, { ...device, numbers: rest })
    const e: OutboxEntry = {
      id: input.id,
      business_id: input.business_id,
      branch_id: input.branch_id,
      user_id: opts.user_id,
      invoice_number: number,
      grand_total: opts.grand_total,
      created_at: now.toISOString(),
      payload: {
        ...input,
        offline: true,
        device_id: device.id,
        device_created_at: now.toISOString(),
        invoice_number: number,
      },
      state: 'pending',
      attempts: 0,
      next_attempt_at: 0,
      last_error: null,
      synced_at: null,
      result: null,
    }
    await db.outbox.add(e)
    return e
  })
  notifyOffline()
  return {
    id: entry.id,
    invoice_number: entry.invoice_number,
    grand_total: entry.grand_total,
    change: opts.change,
    replayed: false,
    offline: true,
  }
}

/** 2 s, 4 s, 8 s … capped at 5 minutes, plus up to 20% jitter. */
export function backoffMs(attempts: number, random = Math.random): number {
  const base = Math.min(2000 * 2 ** Math.max(0, attempts - 1), 300_000)
  return Math.round(base * (1 + 0.2 * random()))
}

export async function listOutbox(businessId: string): Promise<OutboxEntry[]> {
  const rows = await db.outbox.where('business_id').equals(businessId).toArray()
  return rows.sort((a, b) => b.created_at.localeCompare(a.created_at))
}

/**
 * After a restart nothing can still be in flight: anything left "synchronizing" goes back to
 * pending (safe because of idempotency). Synced entries older than 30 days are removed;
 * unsynced ones are never removed automatically.
 */
export async function recoverOutbox(now = Date.now()) {
  const cutoff = new Date(now - 30 * 86_400_000).toISOString()
  await db.transaction('rw', db.outbox, async () => {
    await db.outbox.where('state').equals('synchronizing').modify({ state: 'pending', next_attempt_at: 0 })
    await db.outbox
      .where('state')
      .equals('synced')
      .filter((e) => (e.synced_at ?? e.created_at) < cutoff)
      .delete()
  })
  notifyOffline()
}

/** Manual retry (Sync Center): send again on the next run, whatever the state. */
export async function retryEntry(id: string) {
  await db.outbox
    .where('id')
    .equals(id)
    .filter((e) => e.state !== 'synced')
    .modify({ state: 'pending', next_attempt_at: 0 })
  notifyOffline()
}

/** Remember the last contact with the server for every device of this business on this browser. */
async function touchDevices(businessId: string, at: string) {
  await db.meta
    .where('key')
    .startsWith(`device:${businessId}:`)
    .modify((row) => {
      row.value = { ...(row.value as LocalDevice), last_online_at: at }
    })
}

export interface SyncReport {
  synced: number
  failed: number
  attention: number
}

const running = new Map<string, Promise<SyncReport>>()

/**
 * Send this user's waiting sales, oldest first. A network failure stops the run and schedules a
 * retry with backoff; a rejection by the server needs a person (requires_attention).
 * Sales made by another user on this device wait until that user signs in (the server records
 * the signed-in user as the cashier).
 */
export function syncOutbox(
  businessId: string,
  userId: string,
  opts: { now?: () => number; onSynced?: () => void } = {},
): Promise<SyncReport> {
  const current = running.get(businessId)
  if (current) return current
  const run = runSync(businessId, userId, opts.now ?? Date.now).finally(() => running.delete(businessId))
  running.set(businessId, run)
  return run.then((r) => {
    if (r.synced > 0) opts.onSynced?.()
    return r
  })
}

async function runSync(businessId: string, userId: string, now: () => number): Promise<SyncReport> {
  const report: SyncReport = { synced: 0, failed: 0, attention: 0 }
  const due = (await db.outbox.where('business_id').equals(businessId).toArray())
    .filter((e) => e.user_id === userId && (e.state === 'pending' || e.state === 'failed') && e.next_attempt_at <= now())
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
  for (const e of due) {
    await db.outbox.update(e.id, { state: 'synchronizing' })
    notifyOffline()
    try {
      const result = (await salesService.createSale(e.payload)) as SaleResult & { flags?: string[] }
      const at = new Date(now()).toISOString()
      await db.outbox.update(e.id, { state: 'synced', synced_at: at, result, last_error: null, attempts: e.attempts + 1 })
      await touchDevices(businessId, at)
      report.synced++
    } catch (err) {
      const attempts = e.attempts + 1
      if (isNetworkError(err)) {
        await db.outbox.update(e.id, {
          state: 'failed',
          attempts,
          next_attempt_at: now() + backoffMs(attempts),
          last_error: 'network',
        })
        report.failed++
        notifyOffline()
        break
      }
      await db.outbox.update(e.id, { state: 'requires_attention', attempts, last_error: toAppError(err).key })
      report.attention++
    }
    notifyOffline()
  }
  return report
}
