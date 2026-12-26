import { describe, expect, it } from 'vitest'
import { splitQuantity } from './scanInput'

describe('quantity typed before the code', () => {
  it('reads "12*" then the scanned code, in Western or Arabic digits', () => {
    expect(splitQuantity('12*6291041500213')).toEqual({ quantity: '12', term: '6291041500213' })
    expect(splitQuantity(' 2.5 * rice ')).toEqual({ quantity: '2.5', term: 'rice' })
    expect(splitQuantity('٣×6291041500213')).toEqual({ quantity: '3', term: '6291041500213' })
    expect(splitQuantity('12*')).toEqual({ quantity: '12', term: '' })
    expect(splitQuantity('10*X')).toEqual({ quantity: '10', term: 'X' })
    expect(splitQuantity('1.50*X')).toEqual({ quantity: '1.5', term: 'X' })
  })

  it('leaves ordinary codes and names alone', () => {
    expect(splitQuantity('12X500')).toEqual({ quantity: null, term: '12X500' })
    expect(splitQuantity('6291041500213')).toEqual({ quantity: null, term: '6291041500213' })
    expect(splitQuantity('0*ABC')).toEqual({ quantity: null, term: '0*ABC' })
  })
})
