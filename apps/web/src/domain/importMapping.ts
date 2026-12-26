import type { ImportRow } from '../data/api/catalog'
import { normalizeDigits } from './money'

/** Accepted column headers (case/space-insensitive; English and Arabic) → import field. */
const ALIASES: Record<keyof ImportRow, string[]> = {
  sku: ['sku', 'code', 'item code', 'product code', 'item no', 'item number', 'رمز', 'الرمز', 'رمز المنتج'],
  name_en: [
    'name',
    'name en',
    'name_en',
    'english name',
    'product name',
    'item name',
    'item',
    'product',
    'item description',
    'product description',
    'الاسم بالإنجليزية',
  ],
  name_ar: ['name ar', 'name_ar', 'arabic name', 'الاسم', 'الاسم بالعربية', 'اسم المنتج'],
  category: ['category', 'الفئة', 'التصنيف'],
  brand: ['brand', 'العلامة التجارية', 'الماركة'],
  unit: ['unit', 'uom', 'الوحدة'],
  barcode: ['barcode', 'bar code', 'barcode no', 'ean', 'upc', 'الباركود'],
  selling_price: [
    'price',
    'selling price',
    'selling_price',
    'retail price',
    'sale price',
    'sales price',
    'unit price',
    'mrp',
    'سعر البيع',
    'السعر',
  ],
  purchase_price: [
    'cost',
    'purchase price',
    'purchase_price',
    'cost price',
    'buying price',
    'unit cost',
    'سعر الشراء',
    'التكلفة',
  ],
  wholesale_price: ['wholesale price', 'wholesale_price', 'wholesale', 'سعر الجملة'],
  tax_code: ['tax code', 'tax_code', 'vat code', 'tax', 'رمز الضريبة'],
  min_stock: ['min stock', 'min_stock', 'minimum stock', 'reorder level', 'الحد الأدنى'],
  warranty_months: ['warranty months', 'warranty_months', 'warranty', 'الضمان'],
  description: ['description', 'details', 'الوصف'],
}

// "sku (required)", "Name *" and "name_en" all normalise to the same key.
const norm = (h: string) =>
  h
    .replace(/\(.*?\)|\*/g, '')
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, ' ')

export interface TemplateColumn {
  key: keyof ImportRow
  required: boolean
  examples: [string, string]
}

/** The import template: column order, whether a value is required, and two example rows. */
export const TEMPLATE_COLUMNS: TemplateColumn[] = [
  { key: 'name_en', required: true, examples: ['iPhone 15 128GB Black', 'USB-C cable 1 m'] },
  { key: 'name_ar', required: false, examples: ['آيفون 15 سعة 128 جيجا أسود', 'كابل USB-C ‏1 متر'] },
  { key: 'sku', required: false, examples: ['EXAMPLE-IPH15-128', 'EXAMPLE-CBL-USBC'] },
  { key: 'category', required: false, examples: ['Mobiles', 'Accessories'] },
  { key: 'brand', required: false, examples: ['Apple', 'Anker'] },
  { key: 'unit', required: false, examples: ['pcs', 'pcs'] },
  { key: 'barcode', required: false, examples: ['0194253401230', ''] },
  { key: 'selling_price', required: false, examples: ['329.000', '3.500'] },
  { key: 'purchase_price', required: false, examples: ['295.0000', '1.2000'] },
  { key: 'wholesale_price', required: false, examples: ['315.000', ''] },
  { key: 'tax_code', required: false, examples: ['STD', 'STD'] },
  { key: 'min_stock', required: false, examples: ['2', '10'] },
  { key: 'warranty_months', required: false, examples: ['12', ''] },
  { key: 'description', required: false, examples: ['', 'Fast charging, braided'] },
]

/** CSV text for the downloadable template: labelled headers plus two example rows. */
export function templateCsv(): string {
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  const header = TEMPLATE_COLUMNS.map((c) => `${c.key} (${c.required ? 'required' : 'optional'})`)
  const rows = [0, 1].map((i) => TEMPLATE_COLUMNS.map((c) => esc(c.examples[i])))
  return [header, ...rows].map((r) => r.join(',')).join('\n') + '\n'
}

/** Map header cells to fields; unknown columns are ignored. */
export function mapHeaders(headers: string[]): (keyof ImportRow | null)[] {
  const lookup = new Map<string, keyof ImportRow>()
  for (const [field, names] of Object.entries(ALIASES) as [keyof ImportRow, string[]][]) {
    for (const n of names) lookup.set(norm(n), field)
  }
  const seen = new Set<keyof ImportRow>()
  return headers.map((h) => {
    const f = lookup.get(norm(String(h ?? '')))
    if (!f || seen.has(f)) return null
    seen.add(f)
    return f
  })
}

const NUMERIC: (keyof ImportRow)[] = ['selling_price', 'purchase_price', 'wholesale_price', 'min_stock', 'warranty_months']

/** Turn raw table rows (first row = headers) into import rows; blank lines are dropped. */
export function toImportRows(table: unknown[][]): { rows: ImportRow[]; fields: (keyof ImportRow | null)[] } {
  if (table.length === 0) return { rows: [], fields: [] }
  const fields = mapHeaders(table[0].map((c) => String(c ?? '')))
  const rows: ImportRow[] = []
  for (const raw of table.slice(1)) {
    const row: Partial<Record<keyof ImportRow, string>> = {}
    raw.forEach((cell, i) => {
      const f = fields[i]
      if (!f || cell === null || cell === undefined) return
      let v = String(cell).trim()
      if (NUMERIC.includes(f)) v = normalizeDigits(v).replace(/,/g, '')
      if (f === 'sku' || f === 'barcode') v = normalizeDigits(v)
      if (v !== '') row[f] = v
    })
    if (Object.keys(row).length === 0) continue
    if (row.sku && /^EXAMPLE-/i.test(row.sku)) continue // template example rows
    rows.push({ sku: '', name_en: '', ...row } as ImportRow)
  }
  return { rows, fields }
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}
