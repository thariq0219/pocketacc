import type { TicketRow } from './kitchen'

/**
 * Draw ticket rows on a canvas the width of the paper and return its pixels. The browser shapes
 * Arabic text, so it prints correctly on printers without Arabic fonts. Browser only (not in tests).
 */
const SIZES = { xl: 96, lg: 34, md: 28, sm: 24 } as const
const FONT = 'Arial, Tahoma, "Noto Sans Arabic", sans-serif'
const ARABIC = /[\u0600-\u06FF]/

function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const words = text.split(/(\s+)/)
  const lines: string[] = []
  let line = ''
  for (const w of words) {
    const next = line + w
    if (line.trim() && ctx.measureText(next).width > width) {
      lines.push(line.trimEnd())
      line = w.trimStart()
    } else line = next
  }
  if (line.trim()) lines.push(line.trimEnd())
  return lines
}

export function renderTicket(rows: TicketRow[], width: number): { rgba: Uint8ClampedArray; width: number; height: number } {
  const pad = 8
  const inner = width - pad * 2
  const canvas = document.createElement('canvas')
  canvas.width = width
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas_unavailable')

  // First pass: lay out lines to know the height.
  type Drawn =
    { text: string; font: string; size: number; align: 'start' | 'center'; rtl: boolean } | { rule: true } | { gap: number }
  const drawn: Drawn[] = []
  for (const r of rows) {
    if (r.kind === 'rule') drawn.push({ rule: true })
    else if (r.kind === 'gap') drawn.push({ gap: 10 })
    else {
      const size = SIZES[r.size]
      const font = `${r.bold ? 'bold ' : ''}${size}px ${FONT}`
      ctx.font = font
      for (const text of wrap(ctx, r.text, inner)) {
        drawn.push({ text, font, size, align: r.align ?? 'start', rtl: ARABIC.test(text) && !/[A-Za-z]/.test(text) })
      }
    }
  }
  const height = pad * 2 + drawn.reduce((h, d) => h + ('rule' in d ? 18 : 'gap' in d ? d.gap : Math.round(d.size * 1.25)), 0)
  canvas.height = height

  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, width, height)
  ctx.fillStyle = '#000'
  ctx.textBaseline = 'top'
  let y = pad
  for (const d of drawn) {
    if ('rule' in d) {
      ctx.fillRect(pad, y + 8, inner, 3)
      y += 18
    } else if ('gap' in d) {
      y += d.gap
    } else {
      ctx.font = d.font
      ctx.direction = d.rtl ? 'rtl' : 'ltr'
      ctx.textAlign = d.align === 'center' ? 'center' : d.rtl ? 'right' : 'left'
      const x = d.align === 'center' ? width / 2 : d.rtl ? width - pad : pad
      ctx.fillText(d.text, x, y)
      y += Math.round(d.size * 1.25)
    }
  }
  return { rgba: ctx.getImageData(0, 0, width, height).data, width, height }
}
