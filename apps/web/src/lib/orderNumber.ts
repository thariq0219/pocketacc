import { nextOrderNumber, tillLetter, type OrderCounter } from '../domain/menu'
import { localToday } from '../domain/overview'

/**
 * Restaurant order numbers are counted on the till, so they work offline: 1, 2, 3 … each day.
 * The first till has no letter; a second till's numbers start with B (B1, B2 …), a third's with C.
 */
const key = (businessId: string) => `pocketacc.orderNumber.${businessId}`

export function takeOrderNumber(businessId: string, deviceCode: string | null, now = new Date()): string {
  let counter: OrderCounter | null = null
  try {
    counter = JSON.parse(localStorage.getItem(key(businessId)) ?? 'null') as OrderCounter | null
  } catch {
    counter = null
  }
  const prefix = !deviceCode || deviceCode === 'D01' ? '' : tillLetter(deviceCode)
  const next = nextOrderNumber(counter, localToday(now), prefix)
  try {
    localStorage.setItem(key(businessId), JSON.stringify(next.counter))
  } catch {
    // storage unavailable: numbers restart with the page
  }
  return next.number
}
