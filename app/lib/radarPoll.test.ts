// Tests for the polling decisions (lib/radarPoll.ts): which stations entering
// the view are stale enough to force-refresh, and the rolling batch that limits
// how many stations each poll refreshes.
import { describe, expect, it } from 'vitest'
import {
  POLL_BATCH_MAX,
  STALE_ON_ENTER_MS,
  pollBatch,
  staleIds,
} from './radarPoll'

describe('constants', () => {
  it('match the agreed limits', () => {
    expect(STALE_ON_ENTER_MS).toBe(5 * 60_000)
    expect(POLL_BATCH_MAX).toBe(9)
  })
})

describe('staleIds', () => {
  const now = 1_800_000_000_000

  it('returns only ids with a recorded time at least 5 minutes old', () => {
    expect(staleIds(['A', 'B', 'C'], { A: now - 6 * 60_000, B: now - 60_000 }, now)).toEqual(['A'])
  })

  it('treats exactly 5 minutes old as stale', () => {
    expect(staleIds(['A'], { A: now - STALE_ON_ENTER_MS }, now)).toEqual(['A'])
  })

  it('never returns ids without a record', () => {
    expect(staleIds(['X', 'Y'], {}, now)).toEqual([])
  })

  it('accepts any iterable and a custom threshold', () => {
    expect(staleIds(new Set(['A', 'B']), { A: now - 2000, B: now - 500 }, now, 1000)).toEqual(['A'])
  })
})

describe('pollBatch', () => {
  const now = 1_800_000_000_000
  const ago = (min: number) => now - min * 60_000

  it('returns every id when there are no more than max', () => {
    expect(pollBatch(['B', 'A'], { A: ago(1), B: ago(2) }, 9)).toEqual(['B', 'A'])
  })

  it('takes the max ids with the oldest data first', () => {
    const fetched: Record<string, number> = {}
    const ids: string[] = []
    for (let i = 1; i <= 45; i++) {
      const id = `S${String(i).padStart(2, '0')}`
      ids.push(id)
      fetched[id] = ago(i % 5) - i // S05 group oldest; i breaks ties
    }
    const batch = pollBatch(ids, fetched, 9)
    expect(batch).toHaveLength(9)
    expect(batch).toEqual(['S44', 'S39', 'S34', 'S29', 'S24', 'S19', 'S14', 'S09', 'S04'])
  })

  it('puts ids that were never fetched first', () => {
    expect(pollBatch(['A', 'B', 'NEW'], { A: ago(3), B: ago(1) }, 2)).toEqual(['NEW', 'A'])
  })

  it('orders equal times by id', () => {
    expect(pollBatch(['C', 'A', 'B'], { A: ago(1), B: ago(1), C: ago(1) }, 2)).toEqual(['A', 'B'])
  })

  it('always includes the selected station, even beyond max', () => {
    const fetched = { A: ago(5), B: ago(4), SEL: ago(0) }
    expect(pollBatch(['A', 'B', 'SEL'], fetched, 2, 'SEL')).toEqual(['A', 'B', 'SEL'])
    expect(pollBatch(['A', 'B', 'SEL'], fetched, 2, 'A')).toEqual(['A', 'B'])
    // Not in view: not added.
    expect(pollBatch(['A', 'B'], fetched, 2, 'SEL')).toEqual(['A', 'B'])
  })

  it('cycles through every station within ceil(n / max) polls', () => {
    const ids = Array.from({ length: 45 }, (_, i) => `S${String(i).padStart(2, '0')}`)
    const fetched: Record<string, number> = Object.fromEntries(ids.map(id => [id, 0]))
    const seen = new Set<string>()
    for (let minute = 1; minute <= 5; minute++) {
      for (const id of pollBatch(ids, fetched, 9)) {
        seen.add(id)
        fetched[id] = minute
      }
    }
    expect(seen.size).toBe(45)
  })

  it('returns an empty list when max is 0 and nothing is selected', () => {
    expect(pollBatch(['A'], { A: ago(1) }, 0)).toEqual([])
  })
})
