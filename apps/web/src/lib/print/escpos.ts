/**
 * ESC/POS raster printing. Tickets are drawn as an image (so Arabic and any font print on printers
 * without them) and sent as GS v 0 bands, which every common 58 / 80 mm thermal printer accepts.
 */

/** Printable dots per line: 80 mm paper = 576 dots, 58 mm = 384 dots (203 dpi). */
export const dotsFor = (paperWidth: 58 | 80) => (paperWidth === 58 ? 384 : 576)

/** RGBA pixels → 1 bit per pixel, packed per row (MSB = left), dark = 1. */
export function toMonochrome(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number, threshold = 160) {
  const bytesPerRow = Math.ceil(width / 8)
  const bits = new Uint8Array(bytesPerRow * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const alpha = rgba[i + 3] / 255
      // Transparent counts as white paper.
      const lum = (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) * alpha + 255 * (1 - alpha)
      if (lum < threshold) bits[y * bytesPerRow + (x >> 3)] |= 0x80 >> (x & 7)
    }
  }
  return { bits, bytesPerRow, height }
}

const BAND = 255 // rows per GS v 0 block: small enough for every printer's buffer

/** A full job: initialise, the image in bands, feed and cut. */
export function rasterJob(image: { bits: Uint8Array; bytesPerRow: number; height: number }, cut = true): Uint8Array {
  const parts: number[][] = [[0x1b, 0x40]] // ESC @ initialise
  for (let y = 0; y < image.height; y += BAND) {
    const rows = Math.min(BAND, image.height - y)
    const header = [0x1d, 0x76, 0x30, 0x00, image.bytesPerRow & 0xff, image.bytesPerRow >> 8, rows & 0xff, rows >> 8]
    parts.push(header, Array.from(image.bits.subarray(y * image.bytesPerRow, (y + rows) * image.bytesPerRow)))
  }
  parts.push([0x1b, 0x64, 0x04]) // ESC d 4: feed past the cutter
  if (cut) parts.push([0x1d, 0x56, 0x42, 0x00]) // GS V B 0: partial cut
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

export function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
