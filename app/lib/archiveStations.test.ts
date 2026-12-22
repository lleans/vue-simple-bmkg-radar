import { describe, expect, it } from 'vitest'
import { archiveStationIds } from './archiveStations'

// Eight stations in a row going east from 106°E.
const stations = Array.from({ length: 8 }, (_, i) => ({ id: `S${i}`, lat: -6, lon: 106 + i }))
const all = new Set(stations.map(s => s.id))
const base = {
  stations,
  visibleIds: all,
  center: { lat: -6, lon: 106 },
  zoom: 7,
  minZoom: 7,
  selected: null,
  previous: [] as string[],
}

describe('archiveStationIds', () => {
  it('takes the 6 stations in view nearest the centre when zoomed in', () => {
    expect(archiveStationIds({ ...base, center: { lat: -6, lon: 113 } })).toEqual(['S7', 'S6', 'S5', 'S4', 'S3', 'S2'])
  })

  it('leaves out stations that are not in view', () => {
    expect(archiveStationIds({ ...base, visibleIds: new Set(['S3', 'S4']) })).toEqual(['S3', 'S4'])
  })

  it('keeps the last stations when zoomed out', () => {
    expect(archiveStationIds({ ...base, zoom: 5, previous: ['S4', 'S5'] })).toEqual(['S4', 'S5'])
  })

  it('takes the nearest ones once when zoomed out with nothing loaded', () => {
    expect(archiveStationIds({ ...base, zoom: 4, visibleIds: new Set() })).toEqual(['S0', 'S1', 'S2', 'S3', 'S4', 'S5'])
  })

  it('keeps the last stations when no station is in view', () => {
    expect(archiveStationIds({ ...base, visibleIds: new Set(), previous: ['S1'] })).toEqual(['S1'])
  })

  it('shows only the picked station', () => {
    expect(archiveStationIds({ ...base, selected: 'S5', previous: ['S1'] })).toEqual(['S5'])
  })
})
