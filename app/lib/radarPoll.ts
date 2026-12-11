// Polling decisions for the radar map, kept pure so they can be unit tested.
// The map polls only the stations in view; a station that comes back into view
// is force-refreshed only when its data is old, and each poll refreshes at most
// POLL_BATCH_MAX stations, oldest data first. Zoomed out, every station is still
// drawn, but they take turns: 45 stations cycle through in 5 polls. Together
// these keep the request rate well under the API's per-address limits and the
// Worker's daily request quota.

/** A station entering the view is force-refreshed when its data is this old. */
export const STALE_ON_ENTER_MS = 5 * 60_000

/** The most stations one poll refreshes (the selected station comes on top). */
export const POLL_BATCH_MAX = 9

/**
 * Ids whose last fetch is at least `staleMs` old. Ids with no recorded fetch are
 * left out: they have never loaded, so the normal fetch handles them.
 */
export function staleIds(
  ids: Iterable<string>,
  lastFetchedMs: Record<string, number>,
  nowMs: number,
  staleMs = STALE_ON_ENTER_MS,
): string[] {
  const out: string[] = []
  for (const id of ids) {
    const at = lastFetchedMs[id]
    if (at !== undefined && nowMs - at >= staleMs) out.push(id)
  }
  return out
}

/**
 * The ids one poll should refresh: at most `max`, oldest fetch first. Ids never
 * fetched count as oldest; equal times are ordered by id. `keep` (the station
 * the user selected) is always included when it is in `ids`, even if that makes
 * `max + 1`, so the station being looked at stays fresh.
 */
export function pollBatch(
  ids: Iterable<string>,
  lastFetchedMs: Record<string, number>,
  max: number,
  keep: string | null = null,
): string[] {
  const all = [...ids]
  const at = (id: string) => lastFetchedMs[id] ?? Number.NEGATIVE_INFINITY
  all.sort((a, b) => at(a) - at(b) || (a < b ? -1 : a > b ? 1 : 0))
  const out = all.slice(0, Math.max(0, max))
  if (keep && !out.includes(keep) && all.includes(keep)) out.push(keep)
  return out
}
