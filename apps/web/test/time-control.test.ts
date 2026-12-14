import { describe, expect, it } from 'vitest'
import { timeControl } from '../src/time-control'

describe('timeControl', () => {
  it('formats standard controls in minutes, with optional increment', () => {
    expect(timeControl('600+5')).toBe('10+5 min')
    expect(timeControl('180')).toBe('3 min')
    expect(timeControl('30+0')).toBe('0.5 min')
  })

  it('formats daily controls', () => {
    expect(timeControl('1/86400')).toBe('Daily')
  })

  it('returns empty string for games without a clock', () => {
    expect(timeControl('-')).toBe('')
    expect(timeControl('')).toBe('')
  })
})
