// Tests for the persisted lightning preferences: the key names, the '1'/'0'
// encoding, the fallback to false for anything unreadable, and the rule that
// turning the layer on turns the sound on.
//
// Every case goes through a fake storage, so no browser (and no throwing
// localStorage) is needed.
import { describe, expect, it } from 'vitest'
import {
  LIGHTNING_ENABLED_KEY,
  LIGHTNING_SOUND_KEY,
  PREF_OFF,
  PREF_ON,
  browserPrefsStorage,
  readBoolPref,
  readLightningPrefs,
  soundAfterLayerToggle,
  writeBoolPref,
  writeLightningPrefs,
  type PrefStorage,
} from './lightningPrefs'

/** An in-memory storage with the two Web Storage methods the module uses. */
function memoryStorage(initial: Record<string, string> = {}): PrefStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
  }
}

/** A storage whose every access throws — Safari "Block All Cookies", or a full quota. */
const throwingStorage: PrefStorage = {
  getItem: () => { throw new Error('SecurityError: storage is blocked') },
  setItem: () => { throw new Error('QuotaExceededError') },
}

describe('keys', () => {
  it('uses the exact localStorage key names', () => {
    expect(LIGHTNING_ENABLED_KEY).toBe('darma.lightning.enabled')
    expect(LIGHTNING_SOUND_KEY).toBe('darma.lightning.sound')
  })

  it('encodes on as "1" and off as "0"', () => {
    expect(PREF_ON).toBe('1')
    expect(PREF_OFF).toBe('0')
  })
})

describe('readBoolPref', () => {
  it('reads an empty storage as false', () => {
    expect(readBoolPref(memoryStorage(), LIGHTNING_ENABLED_KEY)).toBe(false)
  })

  it('reads "1" as true', () => {
    expect(readBoolPref(memoryStorage({ [LIGHTNING_ENABLED_KEY]: '1' }), LIGHTNING_ENABLED_KEY)).toBe(true)
  })

  it('reads any other value as false', () => {
    for (const value of ['0', '', 'true', 'yes', '01', ' 1 ', 'null']) {
      expect(readBoolPref(memoryStorage({ [LIGHTNING_ENABLED_KEY]: value }), LIGHTNING_ENABLED_KEY)).toBe(false)
    }
  })

  it('reads a throwing storage as false instead of throwing', () => {
    expect(() => readBoolPref(throwingStorage, LIGHTNING_ENABLED_KEY)).not.toThrow()
    expect(readBoolPref(throwingStorage, LIGHTNING_ENABLED_KEY)).toBe(false)
  })

  it('treats a missing storage as false', () => {
    expect(readBoolPref(null, LIGHTNING_ENABLED_KEY)).toBe(false)
    expect(readBoolPref(undefined, LIGHTNING_SOUND_KEY)).toBe(false)
  })
})

describe('writeBoolPref', () => {
  it('stores on as "1" and off as "0" under the given key', () => {
    const storage = memoryStorage()
    writeBoolPref(storage, LIGHTNING_ENABLED_KEY, true)
    writeBoolPref(storage, LIGHTNING_SOUND_KEY, false)
    expect(storage.data.get('darma.lightning.enabled')).toBe('1')
    expect(storage.data.get('darma.lightning.sound')).toBe('0')
  })

  it('does not throw when the storage throws on write', () => {
    expect(() => writeBoolPref(throwingStorage, LIGHTNING_ENABLED_KEY, true)).not.toThrow()
  })

  it('does not throw without a storage', () => {
    expect(() => writeBoolPref(null, LIGHTNING_ENABLED_KEY, true)).not.toThrow()
    expect(() => writeBoolPref(undefined, LIGHTNING_SOUND_KEY, false)).not.toThrow()
  })
})

describe('both preferences', () => {
  it('reads both keys', () => {
    const storage = memoryStorage({ [LIGHTNING_ENABLED_KEY]: '1', [LIGHTNING_SOUND_KEY]: '0' })
    expect(readLightningPrefs(storage)).toEqual({ enabled: true, sound: false })
  })

  it('reads an empty storage as both off', () => {
    expect(readLightningPrefs(memoryStorage())).toEqual({ enabled: false, sound: false })
  })

  it('reads a blocked storage as both off without throwing', () => {
    expect(readLightningPrefs(throwingStorage)).toEqual({ enabled: false, sound: false })
  })

  it('writes both keys, and a read round-trips them', () => {
    const storage = memoryStorage()
    writeLightningPrefs(storage, { enabled: true, sound: true })
    expect(readLightningPrefs(storage)).toEqual({ enabled: true, sound: true })
    writeLightningPrefs(storage, { enabled: false, sound: true })
    expect(readLightningPrefs(storage)).toEqual({ enabled: false, sound: true })
  })

  it('writes both keys without throwing on a blocked storage', () => {
    expect(() => writeLightningPrefs(throwingStorage, { enabled: true, sound: true })).not.toThrow()
  })
})

describe('soundAfterLayerToggle', () => {
  it('turns the sound on when the layer is turned on', () => {
    expect(soundAfterLayerToggle(false, true)).toBe(true)
    // Even if the user had just muted it, a fresh switch-on is ON again.
    expect(soundAfterLayerToggle(true, true)).toBe(true)
  })

  it('leaves the sound choice alone when the layer is turned off', () => {
    expect(soundAfterLayerToggle(true, false)).toBe(true)
    expect(soundAfterLayerToggle(false, false)).toBe(false)
  })
})

describe('browserPrefsStorage', () => {
  it('is null on the server (no window), so nothing is read during SSR', () => {
    expect(typeof window).toBe('undefined')
    expect(browserPrefsStorage()).toBeNull()
  })
})
