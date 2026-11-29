// PERSISTED LIGHTNING PREFERENCES.
//
// Two choices are remembered across visits: whether the lightning layer is on
// (useLightning's `lightning:enabled`) and whether the sound cue is on
// (RadarMap.vue's speaker toggle). Each is one localStorage key with the value
// '1' (on) or '0' (off).
//
// Everything here is pure and takes a storage-like object, so the rules are
// unit-tested without a browser (see lightningPrefs.test.ts). localStorage is
// the reason every access is wrapped in try/catch: it THROWS on `getItem` in
// some private windows and when storage is blocked by policy, and it throws on
// `setItem` when the quota is full. A blocked storage must never break the map:
// a read falls back to `false` and a write is silently dropped.
//
// Loaded only on the client, in onMounted. Reading during SSR/setup would make
// the first client render differ from the server HTML (a hydration mismatch),
// so until mount both states stay at their defaults: layer off, sound off.

/** localStorage key: the lightning layer on ('1') or off ('0'). */
export const LIGHTNING_ENABLED_KEY = 'darma.lightning.enabled'
/** localStorage key: the sound cue on ('1') or off ('0'). */
export const LIGHTNING_SOUND_KEY = 'darma.lightning.sound'

/** The on/off encoding stored in both keys. Any other value reads as off. */
export const PREF_ON = '1'
export const PREF_OFF = '0'

/**
 * The part of the Web Storage API this module uses. Narrow on purpose:
 * a test can pass a plain object or a throwing stub, and getItem may throw.
 */
export interface PrefStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

/**
 * localStorage when the browser allows it, otherwise null: null on the server
 * (no `window`) and null when even READING `window.localStorage` throws, which
 * is how Safari's "Block All Cookies" mode presents itself.
 */
export function browserPrefsStorage(): PrefStorage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage ?? null
  } catch {
    return null
  }
}

/**
 * The stored flag: true only for '1'. A missing key, a missing storage, any
 * other value ('true', '0', '', junk) and any throw on read all give false, so
 * an unreadable storage degrades to the default (off) instead of an error.
 */
export function readBoolPref(storage: PrefStorage | null | undefined, key: string): boolean {
  if (!storage) return false
  try {
    return storage.getItem(key) === PREF_ON
  } catch {
    return false
  }
}

/**
 * Stores the flag as '1'/'0'. Never throws: a null storage is a no-op and any
 * setItem failure (private window, blocked storage, quota) is swallowed —
 * a preference is not worth an exception in the map.
 */
export function writeBoolPref(
  storage: PrefStorage | null | undefined,
  key: string,
  value: boolean,
): void {
  if (!storage) return
  try {
    storage.setItem(key, value ? PREF_ON : PREF_OFF)
  } catch {
    // Storage unavailable or full: the choice simply is not remembered.
  }
}

/** Both saved flags, as a fresh visitor sees them (both off) when unreadable. */
export interface LightningPrefs {
  enabled: boolean
  sound: boolean
}

/** Reads both preferences. Missing/broken storage gives { enabled: false, sound: false }. */
export function readLightningPrefs(storage: PrefStorage | null | undefined): LightningPrefs {
  return {
    enabled: readBoolPref(storage, LIGHTNING_ENABLED_KEY),
    sound: readBoolPref(storage, LIGHTNING_SOUND_KEY),
  }
}

/** Persists both preferences. Best effort, never throws. */
export function writeLightningPrefs(
  storage: PrefStorage | null | undefined,
  prefs: LightningPrefs,
): void {
  writeBoolPref(storage, LIGHTNING_ENABLED_KEY, prefs.enabled)
  writeBoolPref(storage, LIGHTNING_SOUND_KEY, prefs.sound)
}

// --- The sound default when the layer is switched on -----------------------

/**
 * The sound state after the USER toggles the lightning layer.
 *
 * Rule: turning the layer ON sets the sound ON, so a user who switches the
 * layer on hears the cue, and can still press the speaker to mute it. Turning
 * the layer OFF leaves the sound flag as it is. The speaker button is hidden
 * while the layer is off (soundButtonVisible), and the next switch-on sets the
 * sound ON again anyway.
 *
 * This is the USER toggle rule only. Restoring saved values on page load does
 * NOT go through here: a saved sound=off with layer=on stays off at load.
 */
export function soundAfterLayerToggle(currentSoundOn: boolean, layerNowOn: boolean): boolean {
  return layerNowOn ? true : currentSoundOn
}
