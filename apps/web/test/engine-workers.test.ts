import { describe, expect, it } from 'vitest'
import { fullEngineWorkers, isCoarsePointer } from '../src/services/engine'

describe('workers for the full engine', () => {
  it.each([
    // Known deviceMemory: behaviour unchanged.
    [7, 8, false, 2],
    [7, 8, true, 2],
    [7, 4, false, 1],
    [7, 4, true, 1],
    [1, 8, false, 1],
    // Unknown memory + fine pointer: at most two.
    [7, undefined, false, 2],
    [1, undefined, false, 1],
    // Unknown memory + coarse pointer: capped at 1.
    [7, undefined, true, 1],
    [2, undefined, true, 1],
  ])('cores=%s, memory=%s GB, coarse=%s -> %s workers', (cores, memoryGb, coarse, expected) => {
    expect(fullEngineWorkers(cores, memoryGb, coarse)).toBe(expected)
  })
})

describe('isCoarsePointer', () => {
  it('treats missing matchMedia as fine (false)', () => {
    expect(isCoarsePointer(undefined)).toBe(false)
  })

  it('returns matchMedia("(pointer: coarse)").matches when present', () => {
    expect(isCoarsePointer((q) => ({ matches: q === '(pointer: coarse)' }))).toBe(true)
    expect(isCoarsePointer(() => ({ matches: false }))).toBe(false)
  })
})
