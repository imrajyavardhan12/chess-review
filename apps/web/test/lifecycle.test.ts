import { describe, expect, it, vi } from 'vitest'
import { installPageLifecycle } from '../src/services/lifecycle'

const pageEvent = (type: 'pagehide' | 'pageshow', persisted?: boolean) =>
  persisted === undefined ? new Event(type) : Object.assign(new Event(type), { persisted })

describe('installPageLifecycle', () => {
  it('ignores persisted pagehide (bfcache) and any subsequent pageshow', () => {
    const target = new EventTarget()
    const unload = vi.fn()
    const revive = vi.fn()
    const dispose = installPageLifecycle(target, { unload, revive })

    target.dispatchEvent(pageEvent('pagehide', true))
    target.dispatchEvent(pageEvent('pageshow', true))
    expect(unload).not.toHaveBeenCalled()
    expect(revive).not.toHaveBeenCalled()
    dispose()
  })

  it('calls unload once on non-persisted pagehide and calls revive once on a later pageshow', () => {
    const target = new EventTarget()
    const unload = vi.fn()
    const revive = vi.fn()
    const dispose = installPageLifecycle(target, { unload, revive })

    target.dispatchEvent(pageEvent('pagehide', false))
    target.dispatchEvent(pageEvent('pagehide'))
    expect(unload).toHaveBeenCalledTimes(1)
    expect(revive).not.toHaveBeenCalled()

    target.dispatchEvent(pageEvent('pageshow', false))
    target.dispatchEvent(pageEvent('pageshow', true))
    expect(revive).toHaveBeenCalledTimes(1)
    dispose()
  })

  it('ignores pageshow with no prior real unload', () => {
    const target = new EventTarget()
    const unload = vi.fn()
    const revive = vi.fn()
    const dispose = installPageLifecycle(target, { unload, revive })

    target.dispatchEvent(pageEvent('pageshow', false))
    target.dispatchEvent(pageEvent('pageshow', true))
    expect(unload).not.toHaveBeenCalled()
    expect(revive).not.toHaveBeenCalled()
    dispose()
  })

  it('removes both listeners when disposed', () => {
    const target = new EventTarget()
    const unload = vi.fn()
    const revive = vi.fn()
    const dispose = installPageLifecycle(target, { unload, revive })

    dispose()
    target.dispatchEvent(pageEvent('pagehide', false))
    target.dispatchEvent(pageEvent('pageshow', false))
    expect(unload).not.toHaveBeenCalled()
    expect(revive).not.toHaveBeenCalled()
  })
})
