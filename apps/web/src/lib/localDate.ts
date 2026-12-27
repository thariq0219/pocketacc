/** Business dates as YYYY-MM-DD in Oman time (the pilot's only country). */
export const todayLocal = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Muscat' }).format(new Date())

export const monthStart = (d: string) => `${d.slice(0, 8)}01`

/** `d` moved by `n` days (calendar arithmetic, no time zone involved). */
export function addDays(d: string, n: number): string {
  const t = new Date(`${d}T00:00:00Z`)
  t.setUTCDate(t.getUTCDate() + n)
  return t.toISOString().slice(0, 10)
}

export const isDate = (d: string | null): d is string => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d))
