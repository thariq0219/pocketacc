import type { KitchenPrinter } from '../../data/api/restaurant'
import type { OrderType } from '../../domain/menu'
import { dotsFor, rasterJob, toBase64, toMonochrome } from './escpos'
import { ticketRows, type KitchenTicket } from './kitchen'
import { renderTicket } from './render'

/**
 * The PocketAcc Print helper on this PC (tools/print-helper). It listens on 127.0.0.1 only and
 * forwards print jobs to network printers; the page cannot reach a printer's IP address itself.
 */
export const HELPER_URL = 'http://127.0.0.1:17777'
export const HELPER_DOWNLOAD = 'https://github.com/thariq0219/pocketacc/releases/latest/download/pocketacc-print.exe'

export type PrintError = 'helper_missing' | 'printer_unreachable' | 'printer_not_local' | 'port_not_allowed' | 'print_failed'

export async function helperStatus(timeoutMs = 1500): Promise<{ ok: boolean; version?: string }> {
  try {
    const res = await fetch(`${HELPER_URL}/status`, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' })
    const body = (await res.json()) as { ok?: boolean; version?: string }
    return { ok: Boolean(body.ok), version: body.version }
  } catch {
    return { ok: false }
  }
}

/** Send raw ESC/POS bytes to a printer through the helper. Throws a PrintError key. */
export async function sendRaw(printer: Pick<KitchenPrinter, 'host' | 'port' | 'copies'>, data: Uint8Array): Promise<void> {
  let res: Response
  try {
    res = await fetch(`${HELPER_URL}/print`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host: printer.host, port: printer.port, copies: printer.copies, data: toBase64(data) }),
      signal: AbortSignal.timeout(25_000),
    })
  } catch {
    throw new Error('helper_missing')
  }
  if (res.ok) return
  const body = (await res.json().catch(() => ({}))) as { error?: string }
  const known: PrintError[] = ['printer_unreachable', 'printer_not_local', 'port_not_allowed']
  throw new Error(known.includes(body.error as PrintError) ? body.error : 'print_failed')
}

/** Draw and print one kitchen ticket. */
export async function printTicket(
  printer: KitchenPrinter,
  ticket: KitchenTicket,
  typeLabel: (t: OrderType) => string,
): Promise<void> {
  const img = renderTicket(ticketRows(ticket, typeLabel), dotsFor(printer.paper_width))
  await sendRaw(printer, rasterJob(toMonochrome(img.rgba, img.width, img.height)))
}
