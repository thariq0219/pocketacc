import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

/**
 * Shows a fixed-width page (such as an A4 invoice) scaled down to the width of its container,
 * with even margins, no sideways scrolling and no empty space under it.
 */
export function FitToWidth({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const page = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ scale: 1, height: 0 })

  useLayoutEffect(() => {
    const b = box.current
    const p = page.current
    if (!b || !p) return
    const measure = () => {
      const width = p.offsetWidth
      const scale = width > 0 ? Math.min(1, b.clientWidth / width) : 1
      setSize({ scale, height: p.offsetHeight * scale })
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(b)
    ro.observe(p)
    return () => ro.disconnect()
  }, [])

  return (
    <div ref={box} className="overflow-hidden" style={{ height: size.height || undefined }}>
      <div ref={page} className="w-max" style={{ transform: `scale(${size.scale})`, transformOrigin: '0 0' }}>
        {children}
      </div>
    </div>
  )
}
