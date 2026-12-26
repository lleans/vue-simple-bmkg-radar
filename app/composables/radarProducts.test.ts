import { describe, expect, it } from 'vitest'
import { RADAR_PRODUCTS, bandsForProduct, radarProductInfo } from './radarProducts'

describe('bandsForProduct', () => {
  it('gives no rate classes for rain totals in mm', () => {
    const totals = RADAR_PRODUCTS.filter(p => bandsForProduct(p).length === 0).map(p => p.code)
    expect(totals).toEqual(['PAC01H', 'PAC06H', 'PAC12H', 'PAC24H', 'QPF'])
  })

  it('keeps the five classes for reflectivity and rain rate', () => {
    expect(bandsForProduct(radarProductInfo('CMAX'))).toHaveLength(5)
    expect(bandsForProduct(radarProductInfo('SRI'))).toHaveLength(5)
  })
})
