import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { locationConsent, saveLocationConsent } from './useUserLocation'

beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('location consent', () => {
  it('is unknown until answered, then remembers yes and no', () => {
    expect(locationConsent()).toBeNull()
    saveLocationConsent(false)
    expect(locationConsent()).toBe(false)
    saveLocationConsent(true)
    expect(locationConsent()).toBe(true)
  })

  it('never counts as a yes when storage is blocked', () => {
    vi.stubGlobal('localStorage', undefined)
    saveLocationConsent(true)
    expect(locationConsent()).toBeNull()
  })
})
