/**
 * Appearance: an accent colour theme and a light / dark / system mode, chosen per device.
 * Tailwind 4 utilities read colours from CSS variables, so switching them here re-colours
 * every screen. Printing always uses the light palette (see index.css).
 */
export const ACCENTS = {
  teal: { 50: '#f0fdfa', 100: '#ccfbf1', 300: '#5eead4', 600: '#0d9488', 700: '#0f766e', 800: '#115e59' },
  blue: { 50: '#eff6ff', 100: '#dbeafe', 300: '#93c5fd', 600: '#2563eb', 700: '#1d4ed8', 800: '#1e40af' },
  indigo: { 50: '#eef2ff', 100: '#e0e7ff', 300: '#a5b4fc', 600: '#4f46e5', 700: '#4338ca', 800: '#3730a3' },
  emerald: { 50: '#ecfdf5', 100: '#d1fae5', 300: '#6ee7b7', 600: '#059669', 700: '#047857', 800: '#065f46' },
  rose: { 50: '#fff1f2', 100: '#ffe4e6', 300: '#fda4af', 600: '#e11d48', 700: '#be123c', 800: '#9f1239' },
  orange: { 50: '#fff7ed', 100: '#ffedd5', 300: '#fdba74', 600: '#ea580c', 700: '#c2410c', 800: '#9a3412' },
  graphite: { 50: '#f8fafc', 100: '#f1f5f9', 300: '#cbd5e1', 600: '#475569', 700: '#334155', 800: '#1e293b' },
} as const

export type Accent = keyof typeof ACCENTS
export type Mode = 'light' | 'dark' | 'system'

const ACCENT_KEY = 'pocketacc.accent'
const MODE_KEY = 'pocketacc.mode'

export function storedAccent(): Accent {
  const v = localStorage.getItem(ACCENT_KEY)
  return v && v in ACCENTS ? (v as Accent) : 'teal'
}

export function storedMode(): Mode {
  const v = localStorage.getItem(MODE_KEY)
  return v === 'light' || v === 'dark' || v === 'system' ? v : 'system'
}

const prefersDark = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches

export function applyAppearance(accent: Accent = storedAccent(), mode: Mode = storedMode()) {
  const root = document.documentElement
  const p = ACCENTS[accent]
  for (const shade of [50, 100, 300, 600, 700, 800] as const) root.style.setProperty(`--accent-${shade}`, p[shade])
  root.dataset.accent = accent
  root.dataset.mode = mode === 'system' ? (prefersDark() ? 'dark' : 'light') : mode
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', p[700])
}

export function setAppearance(accent: Accent, mode: Mode) {
  localStorage.setItem(ACCENT_KEY, accent)
  localStorage.setItem(MODE_KEY, mode)
  applyAppearance(accent, mode)
}

/** Follow the OS when the mode is "system". */
export function watchSystemMode() {
  if (typeof matchMedia === 'undefined') return
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (storedMode() === 'system') applyAppearance()
  })
}
