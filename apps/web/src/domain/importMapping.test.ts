import { describe, expect, it } from 'vitest'
import { chunk, mapHeaders, toImportRows } from './importMapping'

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
