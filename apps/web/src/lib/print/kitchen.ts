import type { KitchenPrinter, MenuData } from '../../data/api/restaurant'
import type { OrderType } from '../../domain/menu'

/** One item on a kitchen ticket. */
export interface TicketLine {
  product_id: string
  qty: string
  name: string
  name_ar: string | null
  options: string[]
  note: string | null
}

export interface KitchenTicket {
  station: string
  orderNumber: string | null
  orderType: OrderType | null
  orderRef: string | null
  invoice: string
  at: Date
  lines: TicketLine[]
}

export interface StationJob {
  stationId: string
  ticket: KitchenTicket
  /** This branch's printer for the station; null = not set up. */
  printer: KitchenPrinter | null
}

/**
 * Split an order by kitchen station: each item goes to its category's station; items whose
 * category has no (active) station print no ticket.
 */
export function stationJobs(
  order: Omit<KitchenTicket, 'station' | 'lines'>,
  lines: TicketLine[],
  categoryOf: (productId: string) => string | null | undefined,
  menu: Pick<MenuData, 'categories' | 'stations' | 'printers'>,
  branchId: string,
): StationJob[] {
  const stationOfCategory = new Map(menu.categories.map((c) => [c.id, c.kitchen_station_id]))
  const active = menu.stations.filter((s) => s.is_active).sort((a, b) => a.sort_order - b.sort_order)
  return active
    .map((s) => ({
      stationId: s.id,
      ticket: {
        ...order,
        station: s.name,
        lines: lines.filter((l) => {
          const cat = categoryOf(l.product_id)
          return cat ? stationOfCategory.get(cat) === s.id : false
        }),
      },
      printer: menu.printers.find((p) => p.station_id === s.id && p.branch_id === branchId) ?? null,
    }))
    .filter((j) => j.ticket.lines.length > 0)
}

export type TicketRow =
  | { kind: 'text'; text: string; size: 'xl' | 'lg' | 'md' | 'sm'; bold?: boolean; align?: 'start' | 'center' }
  | { kind: 'rule' }
  | { kind: 'gap' }

const time = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`

/** What a kitchen ticket says, top to bottom (drawn by renderTicket). */
export function ticketRows(t: KitchenTicket, typeLabel: (t: OrderType) => string): TicketRow[] {
  const rows: TicketRow[] = [{ kind: 'text', text: t.station.toUpperCase(), size: 'md', bold: true, align: 'center' }]
  if (t.orderNumber) rows.push({ kind: 'text', text: t.orderNumber, size: 'xl', bold: true, align: 'center' })
  const kind = [t.orderType ? typeLabel(t.orderType) : null, t.orderRef].filter(Boolean).join(' · ')
  if (kind) rows.push({ kind: 'text', text: kind, size: 'lg', bold: true, align: 'center' })
  rows.push({ kind: 'text', text: `${time(t.at)} · ${t.invoice}`, size: 'sm', align: 'center' }, { kind: 'rule' })
  for (const l of t.lines) {
    rows.push({ kind: 'text', text: `${l.qty} × ${l.name}`, size: 'lg', bold: true })
    if (l.name_ar && l.name_ar !== l.name) rows.push({ kind: 'text', text: l.name_ar, size: 'md' })
    for (const o of l.options) rows.push({ kind: 'text', text: `   + ${o}`, size: 'md' })
    if (l.note) rows.push({ kind: 'text', text: `   ** ${l.note} **`, size: 'md', bold: true })
    rows.push({ kind: 'gap' })
  }
  rows.push({ kind: 'rule' })
  return rows
}
