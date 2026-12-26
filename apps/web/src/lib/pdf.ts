/**
 * Where each PDF page starts (in canvas pixels). A page ends at the last safe edge (bottom of a
 * table row or block) that fits, as long as that keeps the page at least half full; otherwise it
 * is cut at the full page height (a single block taller than a page).
 */
export function pageStarts(total: number, pagePx: number, safeEdges: number[]): number[] {
  const edges = [...new Set(safeEdges.map((e) => Math.round(e)))].sort((a, b) => a - b)
  const starts: number[] = []
  let y = 0
  while (y < total) {
    starts.push(y)
    if (y + pagePx >= total) break
    const limit = y + pagePx
    const fit = edges.filter((e) => e > y + pagePx / 2 && e <= limit)
    y = fit.length ? fit[fit.length - 1] : limit
  }
  return starts
}

/** Bottom edges of table rows and blocks inside `el`, in pixels of a canvas `scale` times larger. */
function safeEdges(el: HTMLElement, scale: number): number[] {
  const top = el.getBoundingClientRect().top
  const nodes = el.querySelectorAll('tr, thead, tbody > *, .receipt > *, .receipt > * > *')
  return [...nodes].map((n) => (n.getBoundingClientRect().bottom - top) * scale).filter((e) => e > 0)
}

/**
 * A4 PDF from a rendered document. The page is drawn by the browser (so Arabic shaping and
 * fonts match the screen), captured as an image and split over A4 pages between table rows.
 * Libraries load only when a PDF is actually made.
 */
export async function elementToPdf(el: HTMLElement, fileName: string): Promise<File> {
  const [{ toCanvas }, { jsPDF }] = await Promise.all([import('html-to-image'), import('jspdf')])
  const canvas = await toCanvas(el, { pixelRatio: 2, backgroundColor: '#ffffff', cacheBust: true })
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true })
  const margin = 12
  const contentW = 210 - margin * 2
  const contentH = 297 - margin * 2
  const pxPerMm = canvas.width / contentW
  const pagePx = Math.floor(contentH * pxPerMm)
  const scale = canvas.height / Math.max(1, el.getBoundingClientRect().height)
  const starts = pageStarts(canvas.height, pagePx, safeEdges(el, scale))
  starts.forEach((y, page) => {
    const h = (starts[page + 1] ?? canvas.height) - y
    const slice = document.createElement('canvas')
    slice.width = canvas.width
    slice.height = h
    const ctx = slice.getContext('2d')
    if (ctx) {
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, slice.width, h)
      ctx.drawImage(canvas, 0, y, canvas.width, h, 0, 0, canvas.width, h)
    }
    if (page > 0) pdf.addPage()
    pdf.addImage(slice.toDataURL('image/jpeg', 0.92), 'JPEG', margin, margin, contentW, h / pxPerMm)
  })
  return new File([pdf.output('blob')], fileName, { type: 'application/pdf' })
}

/** Share sheet on phones (WhatsApp, email…); download where sharing files is not supported. */
export async function shareOrDownload(file: File, title: string): Promise<'shared' | 'downloaded'> {
  if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title })
      return 'shared'
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'shared'
      // NotAllowedError (share no longer allowed after a slow PDF) → fall back to download.
    }
  }
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = file.name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return 'downloaded'
}

/**
 * Public address of a document's QR view. Production builds print one fixed address
 * (VITE_PUBLIC_DOC_ORIGIN, e.g. https://inv.pocketacc.app) whichever address the app was used from.
 */
export function publicDocumentUrl(
  token: string,
  docOrigin = import.meta.env.VITE_PUBLIC_DOC_ORIGIN as string | undefined,
): string {
  if (docOrigin) return `${docOrigin.replace(/\/+$/, '')}/i/${encodeURIComponent(token)}`
  return new URL(`${import.meta.env.BASE_URL}i/${token}`, window.location.origin).toString()
}

/** QR code image (data URL) for a text. */
export async function qrDataUrl(text: string): Promise<string> {
  const QR = await import('qrcode')
  return QR.toDataURL(text, { margin: 1, width: 280, errorCorrectionLevel: 'M' })
}
