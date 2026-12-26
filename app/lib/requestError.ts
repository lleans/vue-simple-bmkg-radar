// The short reason a dialog shows when a radar request fails. The raw status,
// code and message are for the console, not for the screen.

export function requestErrorText(e: unknown): string {
  const err = e as { name?: string, message?: string, statusCode?: number, status?: number, data?: { error?: string, message?: string } } | null
  if (err?.name === 'AbortError') return 'No answer in time'
  const status = err?.statusCode ?? err?.status
  const text = `${err?.data?.error ?? ''} ${err?.data?.message ?? ''} ${err?.message ?? ''}`
  if (status === 429) return 'Too many requests'
  if (/Failed to fetch|NetworkError/i.test(text)) return 'Connection failed'
  // The proxy names the upstream in its code or message when BMKG is the one failing.
  if (/upstream/i.test(text)) return 'BMKG data unavailable'
  return 'Server error'
}
