import { Money } from './money'

/**
 * Restaurant edition: menu options (modifier groups) and order numbers. Pure functions; the
 * server prices options again on create_sale (migration 40) and refuses a choice out of range.
 */
export interface MenuOption {
  id: string
  name_en: string
  name_ar: string | null
  price_delta: string
  sort_order: number
  is_active: boolean
}

export interface MenuGroup {
  id: string
  name_en: string
  name_ar: string | null
  min_select: number
  max_select: number
  sort_order: number
  is_active: boolean
  options: MenuOption[]
}

/** An option chosen on a cart line (a snapshot, so the receipt can be printed offline). */
export interface ChosenOption {
  id: string
  name_en: string
  name_ar: string | null
  price: string
}

export type OrderType = 'takeaway' | 'dine_in' | 'car'
export const ORDER_TYPES: OrderType[] = ['takeaway', 'dine_in', 'car']

export interface OrderDetails {
  type: OrderType
  /** Car or customer details, e.g. "White Patrol 1234". */
  ref: string
}

/** Groups offered with a product, active ones only, in the product's order. */
export function groupsFor(
  productId: string,
  groups: MenuGroup[],
  links: { product_id: string; group_id: string; sort_order: number }[],
): MenuGroup[] {
  const byId = new Map(groups.map((g) => [g.id, g]))
  return links
    .filter((l) => l.product_id === productId)
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((l) => byId.get(l.group_id))
    .filter((g): g is MenuGroup => Boolean(g?.is_active))
    .map((g) => ({ ...g, options: g.options.filter((o) => o.is_active).sort((a, b) => a.sort_order - b.sort_order) }))
}

/** Groups whose choice is out of range (too few or too many), by id. */
export function choiceProblems(groups: MenuGroup[], chosen: ReadonlySet<string>): string[] {
  return groups
    .filter((g) => {
      const n = g.options.filter((o) => chosen.has(o.id)).length
      return n < g.min_select || n > g.max_select
    })
    .map((g) => g.id)
}

/** Choose or unchoose an option: a one-choice group swaps, a full group ignores more. */
export function toggleOption(groups: MenuGroup[], chosen: ReadonlySet<string>, optionId: string): Set<string> {
  const next = new Set(chosen)
  const group = groups.find((g) => g.options.some((o) => o.id === optionId))
  if (!group) return next
  if (next.has(optionId)) {
    next.delete(optionId)
    return next
  }
  const inGroup = group.options.filter((o) => next.has(o.id))
  if (group.max_select === 1) inGroup.forEach((o) => next.delete(o.id))
  else if (inGroup.length >= group.max_select) return next
  next.add(optionId)
  return next
}

/** The chosen options in display order (group, then option), as cart snapshots. */
export function chosenOptions(groups: MenuGroup[], chosen: ReadonlySet<string>): ChosenOption[] {
  return [...groups]
    .sort((a, b) => a.sort_order - b.sort_order || a.name_en.localeCompare(b.name_en))
    .flatMap((g) =>
      g.options
        .filter((o) => chosen.has(o.id))
        .map((o) => ({ id: o.id, name_en: o.name_en, name_ar: o.name_ar, price: Money.of(o.price_delta).toString() })),
    )
}

export const optionsTotal = (options: ChosenOption[]) => options.reduce((sum, o) => sum.plus(o.price), Money.zero()).toString()

/** "Burger (Large, Cheese)": the same name the server gives the sale line. */
export function nameWithOptions(name: string, options: ChosenOption[], lang: 'en' | 'ar' = 'en'): string {
  if (options.length === 0) return name
  const names = options.map((o) => (lang === 'ar' ? (o.name_ar ?? o.name_en) : o.name_en))
  return `${name} (${names.join(lang === 'ar' ? '، ' : ', ')})`
}

/** The till's letter when a business has several tills: D01 → A, D02 → B … D26 → Z, then the number. */
export function tillLetter(deviceCode: string | null | undefined): string {
  const n = Number(/^D(\d+)$/.exec(deviceCode ?? '')?.[1] ?? 0)
  if (n >= 1 && n <= 26) return String.fromCharCode(64 + n)
  return n > 26 ? String(n) : ''
}

export interface OrderCounter {
  date: string
  last: number
}

/** The next order number of the day: starts at 1 each business day; A12 with several tills. */
export function nextOrderNumber(
  counter: OrderCounter | null,
  today: string,
  prefix: string,
): { number: string; counter: OrderCounter } {
  const last = counter && counter.date === today ? counter.last : 0
  const n = last >= 999 ? 1 : last + 1
  return { number: `${prefix}${n}`, counter: { date: today, last: n } }
}
