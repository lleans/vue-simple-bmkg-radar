import { describe, expect, it } from 'vitest'
import { archiveStationIds, archiveZoomNotice } from './archiveStations'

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

describe('archiveZoomNotice', () => {
  const view = { zoom: 5, minZoom: 7, selected: null, shown: 6 }

  it('says why no new stations load when zoomed out', () => {
    expect(archiveZoomNotice(view)).toBe(
      'Zoomed out, the archive keeps the same 6 stations. Zoom in to load the ones you are looking at: each station is a separate request, and the server allows only 30 a minute.',
    )
  })

  it('counts a single station', () => {
    expect(archiveZoomNotice({ ...view, shown: 1 })).toContain('the same 1 station.')
  })

  it('stays quiet when zoomed in, when one station is picked, or with nothing shown', () => {
    expect(archiveZoomNotice({ ...view, zoom: 7 })).toBeNull()
    expect(archiveZoomNotice({ ...view, selected: 'S1' })).toBeNull()
    expect(archiveZoomNotice({ ...view, shown: 0 })).toBeNull()
  })
})
