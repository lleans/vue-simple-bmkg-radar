import { describe, expect, it } from 'vitest'
import { createImageQueue } from './imageQueue'

function drain(q: ReturnType<typeof createImageQueue>): string[] {
  const out: string[] = []
  for (let u = q.shift(); u !== undefined; u = q.shift()) out.push(u)
  return out
}

describe('image queue', () => {
  it('starts in the order pushed', () => {
    const q = createImageQueue()
    q.push('a')
    q.push('b')
    expect(drain(q)).toEqual(['a', 'b'])
  })

  it('moves the wanted urls to the front, in the wanted order', () => {
    const q = createImageQueue()
    for (const u of ['a', 'b', 'c', 'd']) q.push(u)
    q.prioritize(['d', 'c'], () => true)
    expect(drain(q)).toEqual(['d', 'c', 'a', 'b'])
  })

  it('drops and reports unwanted urls that may be dropped, keeps the others', () => {
    const q = createImageQueue()
    for (const u of ['old1', 'keep', 'old2', 'now']) q.push(u)
    const dropped = q.prioritize(['now'], u => !u.startsWith('old'))
    expect(dropped).toEqual(['old1', 'old2'])
    expect(drain(q)).toEqual(['now', 'keep'])
  })

  it('does not add a wanted url that is not queued', () => {
    const q = createImageQueue()
    q.push('a')
    q.prioritize(['loaded-already', 'a', 'a'], () => true)
    expect(drain(q)).toEqual(['a'])
  })
})
