import { describe, expect, it } from 'vitest'
import { dotsFor, rasterJob, toBase64, toMonochrome } from './escpos'
import { stationJobs, ticketRows, type TicketLine } from './kitchen'

describe('ESC/POS raster', () => {
  it('packs dark pixels into bits, left to right; transparent is paper', () => {
    // 10 × 1: black, white, black…, last pixel transparent black.
    const px: number[] = []
    for (let x = 0; x < 10; x++) px.push(...(x % 2 === 0 ? [0, 0, 0, 255] : [255, 255, 255, 255]))
    px.splice(36, 4, 0, 0, 0, 0)
    const m = toMonochrome(new Uint8Array(px), 10, 1)
    expect(m.bytesPerRow).toBe(2)
    expect(Array.from(m.bits)).toEqual([0b10101010, 0b10000000])
  })

  it('wraps the image in initialise, GS v 0 bands, feed and cut', () => {
    const image = { bits: new Uint8Array(2 * 300).fill(0xff), bytesPerRow: 2, height: 300 }
    const job = rasterJob(image)
    expect(Array.from(job.subarray(0, 10))).toEqual([0x1b, 0x40, 0x1d, 0x76, 0x30, 0x00, 2, 0, 255, 0])
    const second = 2 + 8 + 2 * 255
    expect(Array.from(job.subarray(second, second + 8))).toEqual([0x1d, 0x76, 0x30, 0x00, 2, 0, 45, 0])
    expect(Array.from(job.subarray(job.length - 7))).toEqual([0x1b, 0x64, 0x04, 0x1d, 0x56, 0x42, 0x00])
    expect(job.length).toBe(2 + 8 * 2 + 600 + 7)
  })

  it('paper widths and base64', () => {
    expect(dotsFor(80)).toBe(576)
    expect(dotsFor(58)).toBe(384)
    expect(toBase64(new Uint8Array([0x1b, 0x40, 0xff]))).toBe('G0D/')
  })
})

const line = (product_id: string, extra: Partial<TicketLine> = {}): TicketLine => ({
  product_id,
  qty: '1',
  name: product_id,
  name_ar: null,
  options: [],
  note: null,
  ...extra,
})
const menu = {
  categories: [
    { id: 'burgers', name_en: 'Burgers', name_ar: null, sort_order: 0, is_active: true, kitchen_station_id: 'grill' },
    { id: 'drinks', name_en: 'Drinks', name_ar: null, sort_order: 1, is_active: true, kitchen_station_id: 'bar' },
    { id: 'retail', name_en: 'Retail', name_ar: null, sort_order: 2, is_active: true, kitchen_station_id: null },
  ],
  stations: [
    { id: 'bar', name: 'Drinks', sort_order: 1, is_active: true },
    { id: 'grill', name: 'Grill', sort_order: 0, is_active: true },
    { id: 'old', name: 'Old', sort_order: 2, is_active: false },
  ],
  printers: [{ station_id: 'grill', branch_id: 'b1', host: '192.168.1.50', port: 9100, paper_width: 80 as const, copies: 1 }],
}
const order = {
  orderNumber: '17',
  orderType: 'car' as const,
  orderRef: 'White Patrol',
  invoice: 'INV-1',
  at: new Date(2026, 11, 27, 14, 5),
}

describe('kitchen tickets', () => {
  it('one ticket per station with its items; items without a station print nothing', () => {
    const cat: Record<string, string> = { burger: 'burgers', cola: 'drinks', water: 'retail', fries: 'burgers' }
    const jobs = stationJobs(order, [line('burger'), line('cola'), line('water'), line('fries')], (p) => cat[p], menu, 'b1')
    expect(jobs.map((j) => [j.ticket.station, j.ticket.lines.map((l) => l.product_id), j.printer?.host ?? null])).toEqual([
      ['Grill', ['burger', 'fries'], '192.168.1.50'],
      ['Drinks', ['cola'], null],
    ])
    expect(stationJobs(order, [line('water')], (p) => cat[p], menu, 'b1')).toEqual([])
  })

  it('the ticket shows the order number large, the car, then items with options and the note', () => {
    const rows = ticketRows(
      {
        ...order,
        station: 'Grill',
        lines: [line('burger', { qty: '2', name: 'Burger', name_ar: 'برجر', options: ['Large'], note: 'no onion' })],
      },
      (t) => ({ car: 'Car', takeaway: 'Takeaway', dine_in: 'Dine-in' })[t],
    )
    const texts = rows.map((r) => (r.kind === 'text' ? `${r.size}:${r.text}` : r.kind))
    expect(texts).toEqual([
      'md:GRILL',
      'xl:17',
      'lg:Car · White Patrol',
      'sm:14:05 · INV-1',
      'rule',
      'lg:2 × Burger',
      'md:برجر',
      'md:   + Large',
      'md:   ** no onion **',
      'gap',
      'rule',
    ])
  })
})
