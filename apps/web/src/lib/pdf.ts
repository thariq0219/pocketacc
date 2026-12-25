/**
 * A4 PDF from a rendered document. The page is drawn by the browser (so Arabic shaping and
 * fonts match the screen), captured as an image and split over A4 pages.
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
  for (let y = 0, page = 0; y < canvas.height; y += pagePx, page += 1) {
    const h = Math.min(pagePx, canvas.height - y)
    const slice = document.createElement('canvas')
    slice.width = canvas.width
    slice.height = h
    slice.getContext('2d')?.drawImage(canvas, 0, y, canvas.width, h, 0, 0, canvas.width, h)
    if (page > 0) pdf.addPage()
    pdf.addImage(slice.toDataURL('image/jpeg', 0.92), 'JPEG', margin, margin, contentW, h / pxPerMm)
  }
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

/** Public address of a document's QR view. */
export function publicDocumentUrl(token: string): string {
  return new URL(`${import.meta.env.BASE_URL}i/${token}`, window.location.origin).toString()
}

/** QR code image (data URL) for a text. */
export async function qrDataUrl(text: string): Promise<string> {
  const QR = await import('qrcode')
  return QR.toDataURL(text, { margin: 1, width: 280, errorCorrectionLevel: 'M' })
}
