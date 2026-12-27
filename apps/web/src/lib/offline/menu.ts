import { useQuery } from '@tanstack/react-query'
import { isNetworkError } from '../../data/api/errors'
import { restaurantService, type MenuData } from '../../data/api/restaurant'
import { getMeta, setMeta, db, type CachedItem } from './db'

/**
 * The restaurant menu (options, categories, kitchen stations and printers), kept on the device
 * so the till keeps taking orders and printing kitchen tickets without a connection.
 */
const menuKey = (businessId: string) => `menu:${businessId}`

export async function loadMenu(businessId: string): Promise<MenuData> {
  try {
    const menu = await restaurantService.menu(businessId)
    await setMeta(menuKey(businessId), menu)
    return menu
  } catch (e) {
    const cached = await getMeta<MenuData>(menuKey(businessId))
    if (cached && (isNetworkError(e) || !navigator.onLine)) return cached
    throw e
  }
}

export const useMenu = (businessId: string, enabled = true) =>
  useQuery({
    queryKey: ['menu', businessId],
    queryFn: () => loadMenu(businessId),
    enabled: enabled && Boolean(businessId),
    networkMode: 'always',
    staleTime: 60_000,
  })

/** Sellable items of one category from the device catalog, by name. */
export async function itemsInCategory(businessId: string, categoryId: string | null): Promise<CachedItem[]> {
  const items = await db.items
    .where('business_id')
    .equals(businessId)
    .filter((i) => (i.category_id ?? null) === categoryId)
    .toArray()
  return items.sort(
    (a, b) => (a.product_en ?? a.name_en).localeCompare(b.product_en ?? b.name_en) || a.name_en.localeCompare(b.name_en),
  )
}
