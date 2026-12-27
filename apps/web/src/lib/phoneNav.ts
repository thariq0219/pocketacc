export interface NavItem {
  to: string
  label: string
  end: boolean
}

/** Phones get a bottom bar with these first (whichever the role may use), and the rest under More. */
const PHONE_FIRST = {
  simple: ['/', '/daily-sales', '/bills', '/reports'],
  full: ['/', '/pos', '/sales', '/overview', '/stock'],
}
export const PHONE_TABS = 4

/** The phone's bottom tabs (in PHONE_FIRST order, at most PHONE_TABS) and everything else, which goes under More. */
export function splitForPhone(items: NavItem[], simple: boolean): { tabs: NavItem[]; more: NavItem[] } {
  const tabs = PHONE_FIRST[simple ? 'simple' : 'full']
    .map((to) => items.find((i) => i.to === to))
    .filter((i): i is NavItem => Boolean(i))
    .slice(0, PHONE_TABS)
  return { tabs, more: items.filter((i) => !tabs.includes(i)) }
}
