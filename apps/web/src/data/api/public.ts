import type { BusinessProfile, SaleDetail } from './sales'
import { unwrap } from './services'
import { supabase } from './supabaseClient'

/** What the public QR view returns (safe fields only; see public_document in the database). */
export interface PublicDocument {
  business: BusinessProfile
  branch: { name_en: string; name_ar: string | null } | null
  header: SaleDetail['header']
  items: SaleDetail['items']
  payments: SaleDetail['payments']
  original: { invoice_number: string } | null
  credit_note: { invoice_number: string } | null
  /** Partial returns (credit notes) of this invoice. */
  returns?: { invoice_number: string; total: string }[]
}

/** Branding for <name>.pocketacc.app before sign-in (open businesses only). */
export interface HostBusiness {
  id: string
  name_en: string
  name_ar: string | null
  logo_path: string | null
  /** Home-screen icon (square PNG), when the business has one. */
  icon_path?: string | null
}

/** An address that was replaced: it forwards to the new one (migration 23). */
export interface MovedAddress {
  moved_to: string
}

export const publicService = {
  async businessBySubdomain(subdomain: string): Promise<HostBusiness | MovedAddress | null> {
    return unwrap(supabase.rpc('business_by_subdomain', { p_subdomain: subdomain }))
  },

  /** Works signed out: anyone holding the QR token may read that one document. */
  async document(token: string): Promise<PublicDocument | null> {
    return unwrap(supabase.rpc('public_document', { p_token: token }))
  },
}

/** Shape the public payload like a signed-in sale so the same print templates render it. */
export function publicToSaleDetail(d: PublicDocument): SaleDetail {
  return {
    header: { ...d.header, public_token: null },
    items: d.items,
    payments: d.payments,
    original: d.original ? ({ id: '', invoice_number: d.original.invoice_number } as SaleDetail['original']) : null,
    creditNote: d.credit_note ? { id: '', invoice_number: d.credit_note.invoice_number } : null,
  }
}
