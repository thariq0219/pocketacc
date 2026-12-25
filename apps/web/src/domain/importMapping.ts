import type { ImportRow } from '../data/api/catalog'
import { normalizeDigits } from './money'

/** Accepted column headers (case/space-insensitive; English and Arabic) → import field. */
const ALIASES: Record<keyof ImportRow, string[]> = {
  sku: ['sku', 'code', 'item code', 'product code', 'رمز', 'الرمز', 'رمز المنتج'],
  name_en: ['name', 'name en', 'name_en', 'english name', 'product name', 'item name', 'الاسم بالإنجليزية'],
  name_ar: ['name ar', 'name_ar', 'arabic name', 'الاسم', 'الاسم بالعربية', 'اسم المنتج'],
  category: ['category', 'الفئة', 'التصنيف'],
  brand: ['brand', 'العلامة التجارية', 'الماركة'],
  unit: ['unit', 'uom', 'الوحدة'],
  barcode: ['barcode', 'ean', 'upc', 'الباركود'],
  selling_price: ['price', 'selling price', 'selling_price', 'retail price', 'سعر البيع', 'السعر'],
  purchase_price: ['cost', 'purchase price', 'purchase_price', 'cost price', 'سعر الشراء', 'التكلفة'],
  wholesale_price: ['wholesale price', 'wholesale_price', 'wholesale', 'سعر الجملة'],
  tax_code: ['tax code', 'tax_code', 'vat code', 'tax', 'رمز الضريبة'],
  min_stock: ['min stock', 'min_stock', 'minimum stock', 'reorder level', 'الحد الأدنى'],
  warranty_months: ['warranty months', 'warranty_months', 'warranty', 'الضمان'],
  description: ['description', 'details', 'الوصف'],
}

const norm = (h: string) =>
  h
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, ' ')

export const TEMPLATE_HEADERS: (keyof ImportRow)[] = [
  'sku',
  'name_en',
  'name_ar',
  'category',
  'brand',
  'unit',
  'barcode',
  'selling_price',
  'purchase_price',
  'wholesale_price',
  'tax_code',
  'min_stock',
  'warranty_months',
  'description',
]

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
    rows.push({ sku: '', name_en: '', ...row } as ImportRow)
  }
  return { rows, fields }
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}
