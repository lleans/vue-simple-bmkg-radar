import { describe, expect, it } from 'vitest'
import { archiveResolution, archiveWindow } from './archiveWindow'

const NOW = Date.parse('2026-12-22T08:30:40Z')
const HOUR = 3_600_000
const iso = (ms: number) => new Date(ms).toISOString()

describe('archiveWindow', () => {
  it('ends at the requested time, floored to the minute', () => {
    const w = archiveWindow(6, NOW - 10 * HOUR, NOW)
    expect(iso(w.endMs)).toBe('2026-12-21T22:30:00.000Z')
    expect(iso(w.startMs)).toBe('2026-12-21T16:30:00.000Z')
  })

  it('never ends in the future', () => {
    const w = archiveWindow(1, NOW + 5 * HOUR, NOW)
    expect(iso(w.endMs)).toBe('2026-12-22T08:30:00.000Z')
  })

  it('keeps the full length at the 48 h limit instead of ending before it starts', () => {
    const w = archiveWindow(6, NOW - 100 * HOUR, NOW)
    // A minute inside the limit: the proxy checks it again a little later.
    expect(iso(w.startMs)).toBe('2026-12-20T08:32:00.000Z')
    expect(w.endMs - w.startMs).toBe(6 * HOUR)
  })
})

describe('archiveResolution', () => {
  it('caps full resolution at high and leaves the rest', () => {
    expect(archiveResolution('full')).toBe('high')
    expect(archiveResolution('high')).toBe('high')
    expect(archiveResolution('medium')).toBe('medium')
    expect(archiveResolution('low')).toBe('low')
  })
})
