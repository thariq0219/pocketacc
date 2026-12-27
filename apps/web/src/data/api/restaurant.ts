import type { MenuGroup } from '../../domain/menu'
import { supabase } from './supabaseClient'
import { unwrap } from './services'

/** Restaurant edition (migration 40): menu options and kitchen stations. Writes go through RPCs. */
export interface ProductGroupLink {
  product_id: string
  group_id: string
  sort_order: number
}

export interface KitchenStation {
  id: string
  name: string
  sort_order: number
  is_active: boolean
}

export interface KitchenPrinter {
  station_id: string
  branch_id: string
  host: string
  port: number
  paper_width: 58 | 80
  copies: number
}

export interface MenuCategory {
  id: string
  name_en: string
  name_ar: string | null
  sort_order: number
  is_active: boolean
  kitchen_station_id: string | null
}

/** Everything the restaurant till needs besides the product catalog (kept on the device for offline). */
export interface MenuData {
  groups: MenuGroup[]
  links: ProductGroupLink[]
  categories: MenuCategory[]
  stations: KitchenStation[]
  printers: KitchenPrinter[]
}

export interface GroupInput {
  id?: string
  business_id: string
  name_en: string
  name_ar: string | null
  min_select: number
  max_select: number
  sort_order: number
  is_active: boolean
  options: { id?: string; name_en: string; name_ar: string | null; price_delta: string }[]
}

export interface StationInput {
  id?: string
  business_id: string
  branch_id: string
  name: string
  sort_order: number
  is_active: boolean
  category_ids: string[]
  /** This branch's printer; null removes it. */
  printer: { host: string; port: number; paper_width: 58 | 80; copies: number } | null
}

type GroupRow = Omit<MenuGroup, 'options'>
type OptionRow = MenuGroup['options'][number] & { group_id: string }

export const restaurantService = {
  async menu(businessId: string): Promise<MenuData> {
    const [groups, options, links, categories, stations, printers] = await Promise.all([
      unwrap(
        supabase
          .from('modifier_groups')
          .select('id, name_en, name_ar, min_select, max_select, sort_order, is_active')
          .eq('business_id', businessId)
          .order('sort_order')
          .order('name_en'),
      ) as Promise<GroupRow[] | null>,
      unwrap(
        supabase
          .from('modifier_options')
          .select('id, group_id, name_en, name_ar, price_delta, sort_order, is_active')
          .eq('business_id', businessId)
          .order('sort_order'),
      ) as Promise<OptionRow[] | null>,
      unwrap(
        supabase.from('product_modifier_groups').select('product_id, group_id, sort_order').eq('business_id', businessId),
      ) as Promise<ProductGroupLink[] | null>,
      unwrap(
        supabase
          .from('categories')
          .select('id, name_en, name_ar, sort_order, is_active, kitchen_station_id')
          .eq('business_id', businessId)
          .order('sort_order')
          .order('name_en'),
      ) as Promise<MenuCategory[] | null>,
      unwrap(
        supabase
          .from('kitchen_stations')
          .select('id, name, sort_order, is_active')
          .eq('business_id', businessId)
          .order('sort_order')
          .order('name'),
      ) as Promise<KitchenStation[] | null>,
      unwrap(
        supabase
          .from('kitchen_printers')
          .select('station_id, branch_id, host, port, paper_width, copies')
          .eq('business_id', businessId),
      ) as Promise<KitchenPrinter[] | null>,
    ])
    const byGroup = new Map<string, MenuGroup['options']>()
    for (const { group_id, ...o } of options ?? []) {
      byGroup.set(group_id, [...(byGroup.get(group_id) ?? []), { ...o, price_delta: String(o.price_delta) }])
    }
    return {
      groups: (groups ?? []).map((g) => ({ ...g, options: byGroup.get(g.id) ?? [] })),
      links: links ?? [],
      categories: categories ?? [],
      stations: stations ?? [],
      printers: printers ?? [],
    }
  },

  async saveGroup(input: GroupInput): Promise<string> {
    return (await unwrap(supabase.rpc('save_modifier_group', { p: input }))) as string
  },

  async setProductGroups(businessId: string, productId: string, groupIds: string[]) {
    await unwrap(
      supabase.rpc('set_product_modifier_groups', { p_business: businessId, p_product: productId, p_groups: groupIds }),
    )
  },

  async saveStation(input: StationInput): Promise<string> {
    return (await unwrap(supabase.rpc('save_kitchen_station', { p: input }))) as string
  },
}
