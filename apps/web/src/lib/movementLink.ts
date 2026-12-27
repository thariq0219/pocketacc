/** The page of the document behind a stock movement, or null when it has none. */
export function movementLink(m: { ref_table: string; ref_id: string; ref_parent_id?: string | null }): string | null {
  switch (m.ref_table) {
    case 'sales':
      return `/sales/${m.ref_id}` // invoices and credit notes
    case 'purchases':
      return `/purchases/${m.ref_id}`
    case 'purchase_returns':
      return m.ref_parent_id ? `/purchases/${m.ref_parent_id}` : null // shown on its purchase
    default:
      return null
  }
}
