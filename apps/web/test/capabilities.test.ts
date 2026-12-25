import { describe, expect, it } from 'vitest'
import { checkCapabilities, type CapabilityEnv } from '../src/capabilities'

const healthyEnv = (): CapabilityEnv => ({
  WebAssembly,
  Worker: function FakeWorker() {},
  crypto: { subtle: { digest: async () => new ArrayBuffer(0) } },
})

describe('checkCapabilities', () => {
  it('returns no issues when WebAssembly, Worker, and crypto.subtle are usable', () => {
    expect(checkCapabilities(healthyEnv())).toEqual([])
  })

  it('reports missing WebAssembly (e.g. iOS Lockdown Mode)', () => {
    const env = healthyEnv()
    env.WebAssembly = undefined
    expect(checkCapabilities(env)).toEqual(['wasm'])
  })

  it('reports blocked WebAssembly when compiling a minimal module throws', () => {
    const env = healthyEnv()
    env.WebAssembly = {
      Module: function BlockedModule() {
        throw new Error('WebAssembly compilation blocked')
      } as unknown as typeof WebAssembly.Module,
      instantiate: WebAssembly.instantiate,
    }
    expect(checkCapabilities(env)).toEqual(['wasm'])
  })

  it('reports missing Worker', () => {
    const env = healthyEnv()
    env.Worker = undefined
    expect(checkCapabilities(env)).toEqual(['worker'])
  })

  it('reports missing crypto.subtle (e.g. non-HTTPS context)', () => {
    const env = healthyEnv()
    env.crypto = {}
    expect(checkCapabilities(env)).toEqual(['crypto'])
  })

  it('reports all missing capabilities together', () => {
    expect(checkCapabilities({})).toEqual(['wasm', 'worker', 'crypto'])
  })
})
