// Whether the lightning feed is currently down, so the map can say so instead
// of showing an empty layer (see RadarMap.vue, the notice and the toggle's
// hover card).
//
// Pure: no refs, no timers. useLightning() feeds it the live state of both
// sources, so the answer clears by itself the moment either source delivers.

/** The notice's title. */
export const LIGHTNING_UNAVAILABLE_TITLE = 'Lightning data is currently unavailable'
/** The notice's second line, and the hover card's text while it applies. */
export const LIGHTNING_UNAVAILABLE_NOTE = "BMKG's feed isn't sending data. This clears by itself when it returns."

export interface LightningAvailabilityInput {
  /** The LIGHTNING layer is switched on. */
  enabled: boolean
  /** The last REST fetch's failure message, or null when it did not fail. */
  restError: string | null
  /**
   * Strikes in the last SUCCESSFUL REST fetch, or null before any has
   * succeeded since the layer was switched on. It is kept across a failed poll,
   * which is why `restError` is checked first.
   */
  restStrikeCount: number | null
  /** Strikes currently on screen from the socket (its 3-minute window). */
  socketCount: number
}

/**
 * True when the layer is on, no socket strikes are on screen, and the REST
 * check says the feed is down:
 *  - the last fetch failed (`restError` set), even if an older list is still
 *    held; or
 *  - the last fetch succeeded with zero strikes. The feed normally has
 *    thousands, so an empty list counts as no data.
 *
 * Before the first check has finished (`restError` null and `restStrikeCount`
 * null) it is false, so the notice never flashes while the first request is in
 * flight. A later poll in flight keeps the previous outcome, so the notice
 * neither flashes nor hides while the problem persists.
 */
export function lightningUnavailable(input: LightningAvailabilityInput): boolean {
  if (!input.enabled) return false
  if (input.socketCount > 0) return false
  if (input.restError !== null) return true
  return input.restStrikeCount === 0
}
