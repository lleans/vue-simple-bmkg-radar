// Which stations the archive shows. Kept pure so it can be unit tested.

import { geoDistanceKm } from '~/lib/geo'

// The proxy allows 30 archive requests a minute per IP, one per station.
export const ARCHIVE_STATION_LIMIT = 6

interface StationPoint {
  id: string
  lat: number
  lon: number
}

/**
 * Zoomed in: the stations in view nearest the centre. Zoomed out: the ones
 * already shown, or the nearest to the centre when there are none yet.
 */
export function archiveStationIds(view: {
  stations: StationPoint[]
  visibleIds: ReadonlySet<string>
  center: { lat: number, lon: number }
  zoom: number
  minZoom: number
  selected: string | null
  previous: string[]
}): string[] {
  const { stations, visibleIds, center, zoom, minZoom, selected, previous } = view
  if (selected) return [selected]
  const zoomedIn = zoom >= minZoom
  if (!zoomedIn && previous.length) return previous
  const distance = (s: StationPoint) => geoDistanceKm(center.lon, center.lat, s.lon, s.lat)
  const nearest = stations
    .filter(s => !zoomedIn || visibleIds.has(s.id))
    .sort((a, b) => distance(a) - distance(b))
    .slice(0, ARCHIVE_STATION_LIMIT)
    .map(s => s.id)
  return nearest.length ? nearest : previous
}

/** Why the archive is not following the view, or null when it is. */
export function archiveZoomNotice(view: {
  zoom: number
  minZoom: number
  selected: string | null
  shown: number
}): string | null {
  const { zoom, minZoom, selected, shown } = view
  if (selected || !shown || zoom >= minZoom) return null
  return `Zoomed out, the archive keeps the same ${shown} station${shown === 1 ? '' : 's'}. Zoom in to load the ones you are looking at: each station is a separate request, and the server allows only 30 a minute.`
}
