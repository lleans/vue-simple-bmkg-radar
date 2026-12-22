// Order of the radar images waiting to be downloaded. Scrubbing a long archive
// queues far more frames than can load at once, so the frames on screen have to
// jump the line, and the ones already scrubbed past can be given up.

export function createImageQueue() {
  let urls: string[] = []

  return {
    push(url: string) {
      urls.push(url)
    },
    shift(): string | undefined {
      return urls.shift()
    },
    /**
     * Puts the queued `wanted` urls first, in that order. Of the rest, those
     * `keep` rejects are removed and returned, so the caller can forget them
     * and queue them again later.
     */
    prioritize(wanted: readonly string[], keep: (url: string) => boolean): string[] {
      const queued = new Set(urls)
      const first = [...new Set(wanted)].filter(u => queued.has(u))
      const taken = new Set(first)
      const rest = urls.filter(u => !taken.has(u))
      urls = [...first, ...rest.filter(keep)]
      return rest.filter(u => !keep(u))
    },
  }
}
