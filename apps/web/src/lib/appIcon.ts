/**
 * Home-screen icon from a business logo: the logo centred on a white 512 × 512 square, as a PNG.
 * The logo fills at most 56 % of the side so that it stays inside the circle Android cuts
 * "maskable" icons to (a circle of 80 % of the side), whatever the logo's shape.
 */
export const ICON_SIZE = 512
export const ICON_LOGO_SHARE = 0.56

/** Where the logo goes inside the square: centred, aspect kept, never upscaled past the box. */
export function iconPlacement(width: number, height: number, size = ICON_SIZE) {
  const box = size * ICON_LOGO_SHARE
  const scale = Math.min(box / width, box / height)
  const w = Math.round(width * scale)
  const h = Math.round(height * scale)
  return { x: Math.round((size - w) / 2), y: Math.round((size - h) / 2), w, h }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('image_unreadable'))
    img.src = src
  })
}

/** A square PNG icon from a logo file or data URL. */
export async function squareIcon(logo: Blob | string): Promise<Blob> {
  const url = typeof logo === 'string' ? logo : URL.createObjectURL(logo)
  try {
    const img = await loadImage(url)
    if (!img.naturalWidth || !img.naturalHeight) throw new Error('image_unreadable')
    const canvas = document.createElement('canvas')
    canvas.width = ICON_SIZE
    canvas.height = ICON_SIZE
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('image_unreadable')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, ICON_SIZE, ICON_SIZE)
    const p = iconPlacement(img.naturalWidth, img.naturalHeight)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, p.x, p.y, p.w, p.h)
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('image_unreadable'))), 'image/png'),
    )
  } finally {
    if (typeof logo !== 'string') URL.revokeObjectURL(url)
  }
}
