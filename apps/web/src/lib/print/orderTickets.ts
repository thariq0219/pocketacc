import type { MenuData } from '../../data/api/restaurant'
import type { Cart } from '../../domain/cart'
import { cachedNames, itemKey } from '../offline/catalog'
import { db } from '../offline/db'
import { stationJobs, type StationJob } from './kitchen'

/** The kitchen tickets of an order just paid, from its cart and the device's copy of the menu. */
export async function orderTickets(input: {
  businessId: string
  branchId: string
  cart: Cart
  menu: MenuData
  invoice: string
  orderNumber: string | null
  at?: Date
}): Promise<StationJob[]> {
  const { businessId, cart } = input
  const lines = cart.lines.filter((l) => !l.custom)
  const [names, items] = await Promise.all([
    cachedNames(businessId, lines),
    db.items.bulkGet(lines.map((l) => itemKey(businessId, l.product_id, l.variant_id))),
  ])
  const category = new Map(lines.map((l, i) => [l.product_id, items[i]?.category_id ?? null]))
  return stationJobs(
    {
      orderNumber: input.orderNumber,
      orderType: cart.order?.type ?? null,
      orderRef: cart.order?.ref.trim() || null,
      invoice: input.invoice,
      at: input.at ?? new Date(),
    },
    lines.map((l, i) => ({
      product_id: l.product_id,
      qty: l.quantity,
      name: names[i]?.name_en ?? l.label,
      name_ar: names[i]?.name_ar ?? null,
      options: (l.modifiers ?? []).map((m) => m.name_en),
      note: l.note ?? null,
    })),
    (p) => category.get(p),
    input.menu,
    input.branchId,
  )
}
