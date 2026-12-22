import { describe, expect, it } from 'vitest'
import { archiveFrameAt, archiveResolution, archiveTicks, archiveWindow } from './archiveWindow'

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

describe('archiveTicks', () => {
  it('steps every 5 minutes and ends on the window end', () => {
    const end = Date.parse('2026-12-22T08:32:00Z')
    const ticks = archiveTicks(end - HOUR, end)
    expect(ticks).toHaveLength(13)
    expect(iso(ticks[0]!)).toBe('2026-12-22T07:32:00.000Z')
    expect(iso(ticks[12]!)).toBe('2026-12-22T08:32:00.000Z')
  })
})

describe('archiveFrameAt', () => {
  const at = (hhmm: string) => Date.parse(`2026-12-22T${hhmm}:00Z`)
  const frames = ['07:00', '07:10', '08:00'].map(t => ({ url: t, time_utc: `2026-12-22T${t}:00Z`, forecast_offset_minutes: null }))
  const urlAt = (hhmm: string) => archiveFrameAt(frames, at(hhmm))?.url ?? null

  it('holds the newest scan at or before the tick', () => {
    expect(urlAt('07:10')).toBe('07:10')
    expect(urlAt('07:25')).toBe('07:10')
  })

  it('shows nothing inside a gap longer than 30 minutes', () => {
    expect(urlAt('07:45')).toBeNull()
  })

  it('uses the first scan for a tick just before it, not for one long before', () => {
    expect(urlAt('06:55')).toBe('07:00')
    expect(urlAt('06:40')).toBeNull()
  })
})
