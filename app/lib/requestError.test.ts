import { describe, expect, it } from 'vitest'
import { requestErrorText } from './requestError'

describe('requestErrorText', () => {
  it('names the reason without the raw status or code', () => {
    expect(requestErrorText({ name: 'AbortError' })).toBe('No answer in time')
    expect(requestErrorText({ statusCode: 429, message: '429 Too Many Requests' })).toBe('Too many requests')
    expect(requestErrorText(new Error('[GET] "https://x/api": <no response> Failed to fetch'))).toBe('Connection failed')
    expect(requestErrorText({ statusCode: 502, data: { error: 'upstream_parse_error', message: 'missing field `valuets`' } })).toBe('BMKG data unavailable')
    expect(requestErrorText({ status: 500, message: 'boom' })).toBe('Server error')
    expect(requestErrorText(null)).toBe('Server error')
  })
})
