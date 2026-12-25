import { describe, expect, it } from 'vitest'
import { chunk, mapHeaders, TEMPLATE_COLUMNS, templateCsv, toImportRows } from './importMapping'
import { isValidEan13 } from './lines'

describe('import mapping', () => {
  it('maps English and Arabic headers, ignoring unknown and duplicate columns', () => {
    expect(mapHeaders(['SKU', 'Product Name', 'سعر البيع', 'Colour', 'sku'])).toEqual([
      'sku',
      'name_en',
      'selling_price',
      null,
      null,
    ])
  })

  it('builds rows, normalising Arabic-Indic digits and thousands separators', () => {
    const { rows } = toImportRows([
      ['sku', 'name', 'price', 'barcode'],
      ['A-1', 'Cable', '١٫٢٥٠', '٦٢٩١٠٤١٥٠٠٢١٣'],
      [null, null, null, null],
      ['A-2', 'Charger', '1,250.500', ''],
    ])
    expect(rows).toEqual([
      { sku: 'A-1', name_en: 'Cable', selling_price: '1.250', barcode: '6291041500213' },
      { sku: 'A-2', name_en: 'Charger', selling_price: '1250.500' },
    ])
  })

  it('splits into batches', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
  })
})

describe('template', () => {
  it('labels required columns and round-trips through the importer, skipping example rows', () => {
    const csv = templateCsv()
    const lines = csv.trim().split('\n')
    expect(lines[0].startsWith('sku (required),name_en (required),name_ar (optional)')).toBe(true)
    expect(lines).toHaveLength(3)
    const table = lines.map((l) => l.split(','))
    const { rows, fields } = toImportRows(table)
    expect(fields.slice(0, 3)).toEqual(['sku', 'name_en', 'name_ar'])
    expect(rows).toEqual([]) // both example rows are skipped
  })

  it('example barcodes are valid EAN-13 and every required column is first', () => {
    for (const c of TEMPLATE_COLUMNS.filter((c) => c.key === 'barcode')) {
      for (const e of c.examples) if (e) expect(isValidEan13(e)).toBe(true)
    }
    expect(TEMPLATE_COLUMNS.filter((c) => c.required).map((c) => c.key)).toEqual(['sku', 'name_en'])
  })
})
