// Tests for the "lightning feed unavailable" decision (lib/lightningAvailability.ts).
//
// The inputs are the live state of the two sources, not a flag: the layer
// switch, the last REST outcome (error text, or the strike count of the last
// successful fetch) and the number of socket strikes on screen.
import { describe, expect, it } from 'vitest'
import { lightningUnavailable, type LightningAvailabilityInput } from './lightningAvailability'

/** A layer that is on, with the first REST check done and the feed healthy. */
const healthy: LightningAvailabilityInput = {
  enabled: true,
  restError: null,
  restStrikeCount: 1500,
  socketCount: 0,
}

describe('lightningUnavailable', () => {
  it('is false while the layer is off, whatever the sources say', () => {
    expect(lightningUnavailable({ ...healthy, enabled: false, restError: '502 Bad Gateway', restStrikeCount: 0 })).toBe(false)
    expect(lightningUnavailable({ enabled: false, restError: 'boom', restStrikeCount: null, socketCount: 0 })).toBe(false)
  })

  it('is false while the first REST check is still pending', () => {
    // Switched on, nothing has come back yet: neither an error nor a count.
    expect(lightningUnavailable({ enabled: true, restError: null, restStrikeCount: null, socketCount: 0 })).toBe(false)
  })

  it('is true when the REST check failed and no socket strikes are on screen', () => {
    expect(lightningUnavailable({ enabled: true, restError: '502 Bad Gateway', restStrikeCount: null, socketCount: 0 })).toBe(true)
  })

  it('is true after a failed poll even when an older REST list is still held', () => {
    // restStrikeCount keeps the last good count after a failed poll: the
    // current failure must still win over that old list.
    expect(lightningUnavailable({ enabled: true, restError: '503 Service Unavailable', restStrikeCount: 1500, socketCount: 0 })).toBe(true)
  })

  it('is true when the last REST fetch succeeded with zero strikes and no socket strikes', () => {
    expect(lightningUnavailable({ enabled: true, restError: null, restStrikeCount: 0, socketCount: 0 })).toBe(true)
  })

  it('is false when REST failed but socket strikes are present', () => {
    expect(lightningUnavailable({ enabled: true, restError: '502 Bad Gateway', restStrikeCount: null, socketCount: 12 })).toBe(false)
  })

  it('is false when the last REST fetch has strikes', () => {
    expect(lightningUnavailable(healthy)).toBe(false)
  })

  it('clears by itself as soon as either source delivers strikes, and returns when both stop', () => {
    // REST fails: notice on.
    let state: LightningAvailabilityInput = { enabled: true, restError: '502 Bad Gateway', restStrikeCount: null, socketCount: 0 }
    expect(lightningUnavailable(state)).toBe(true)

    // The socket delivers strikes while REST still fails: notice off.
    state = { ...state, socketCount: 40 }
    expect(lightningUnavailable(state)).toBe(false)

    // The socket goes quiet and the REST retry succeeds with strikes: still off.
    state = { ...state, socketCount: 0, restError: null, restStrikeCount: 1480 }
    expect(lightningUnavailable(state)).toBe(false)

    // The feed is blocked again: the next failed poll turns it on.
    state = { ...state, restError: '502 Bad Gateway' }
    expect(lightningUnavailable(state)).toBe(true)

    // A later successful poll that is empty stays on, and turning the layer off clears it.
    state = { ...state, restError: null, restStrikeCount: 0 }
    expect(lightningUnavailable(state)).toBe(true)
    expect(lightningUnavailable({ ...state, enabled: false })).toBe(false)
  })
})
