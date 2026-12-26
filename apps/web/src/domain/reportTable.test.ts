import { describe, expect, it } from 'vitest'
import { columnsFor, reportCsv, totals, vatCsv } from './reportTable'

describe('report tables', () => {
  it('hides cost and profit without financial access', () => {
    expect(columnsFor('sales_by_product', false).map((c) => c.key)).not.toContain('profit')
    expect(columnsFor('sales_by_product', true).map((c) => c.key)).toEqual(expect.arrayContaining(['cost', 'profit']))
  })

  it('totals money exactly, negatives included', () => {
    const cols = columnsFor('purchase_register', true)
    const rows = [
      { net: '4.000', vat: '0.200', total: '4.200' },
      { net: '-0.800', vat: '-0.040', total: '-0.840' },
      { net: '0.1', vat: '0.005', total: '0.105' },
    ]
    expect(totals(rows, cols)).toEqual({ net: '3.300', vat: '0.165', total: '3.465' })
    expect(totals([{ invoices: 2 }, { invoices: 3 }], columnsFor('sales_by_day', false)).invoices).toBe('5')
  })

  it('writes CSV with escaped text and a totals row', () => {
    const cols = columnsFor('purchases_by_vendor', true)
    const csv = reportCsv(
      [
        {
          name: 'Gulf, "Supplies"',
          vat_number: 'OM1',
          invoices: 1,
          net: '3.200',
          vat: '0.160',
          total: '3.360',
          returns: '0.840',
        },
      ],
      cols,
      (c) => c.label,
    )
    expect(csv.split('\r\n')).toEqual([
      'supplier,vatNumber,invoices,net,vat,total,returns',
      '"Gulf, ""Supplies""",OM1,1,3.200,0.160,3.360,0.840',
      'Total,,1,3.200,0.160,3.360,0.840',
    ])
    expect(
      vatCsv(
        {
          output: [{ tax_code: 'STD', rate: '5.000', taxable: '2.000', vat: '0.100' }],
          output_vat: '0.100',
          input_net: '3.200',
          input_vat: '0.160',
          net_vat: '-0.060',
        },
        (k) => k,
      ).split('\r\n'),
    ).toEqual([
      'section,rate,taxable,vat',
      'outputVat,5.000%,2.000,0.100',
      'outputVat,,,0.100',
      'inputVat,,3.200,0.160',
      'netVat,,,-0.060',
    ])
  })
})
