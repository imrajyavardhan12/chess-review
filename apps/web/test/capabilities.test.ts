import { describe, expect, it } from 'vitest'
import {
  EngineUnavailable,
  assertEngineAvailable,
  checkCapabilities,
  engineUnavailableMessage,
  missingEngineCapabilities,
  type CapabilityEnv,
} from '../src/capabilities'
import { ENGINE_ID, createEngineHost } from '../src/services/engine'

const healthyEnv = (): CapabilityEnv => ({
  WebAssembly,
  Worker: function FakeWorker() {},
  crypto: { subtle: { digest: async () => new ArrayBuffer(0) } },
})

describe('checkCapabilities', () => {
  it('returns no issues when WebAssembly, Worker, and crypto.subtle are usable', () => {
    expect(checkCapabilities(healthyEnv())).toEqual([])
    expect(missingEngineCapabilities(healthyEnv())).toEqual([])
  })

  it('reports missing WebAssembly (e.g. iOS Lockdown Mode)', () => {
    const env = healthyEnv()
    env.WebAssembly = undefined
    expect(checkCapabilities(env)).toEqual(['wasm'])
    expect(missingEngineCapabilities(env)).toEqual(['wasm'])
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
    expect(missingEngineCapabilities(env)).toEqual(['wasm'])
  })

  it('reports missing Worker', () => {
    const env = healthyEnv()
    env.Worker = undefined
    expect(checkCapabilities(env)).toEqual(['worker'])
    expect(missingEngineCapabilities(env)).toEqual(['worker'])
  })

  it('reports missing crypto.subtle (e.g. non-HTTPS context) separately from engine capabilities', () => {
    const env = healthyEnv()
    env.crypto = {}
    expect(checkCapabilities(env)).toEqual(['crypto'])
    expect(missingEngineCapabilities(env)).toEqual([])
  })

  it('reports all missing capabilities together', () => {
    expect(checkCapabilities({})).toEqual(['wasm', 'worker', 'crypto'])
    expect(missingEngineCapabilities({})).toEqual(['wasm', 'worker'])
  })
})

describe('EngineUnavailable choke point', () => {
  it('throws EngineUnavailable with Lockdown Mode steps when WebAssembly is missing', () => {
    const env = healthyEnv()
    env.WebAssembly = undefined
    expect(() => assertEngineAvailable(env)).toThrow(EngineUnavailable)
    expect(() => createEngineHost(ENGINE_ID, env)).toThrow(EngineUnavailable)
    try {
      createEngineHost(ENGINE_ID, env)
    } catch (e) {
      expect(e).toBeInstanceOf(EngineUnavailable)
      expect((e as EngineUnavailable).missing).toEqual(['wasm'])
      expect((e as Error).message).toBe(engineUnavailableMessage(['wasm']))
      expect((e as Error).message).toContain('Lockdown Mode')
      expect((e as Error).message).toContain('Safari’s aA menu → Website Settings → Lockdown Mode off')
      expect((e as Error).message).toContain(
        'Settings → Privacy & Security → Lockdown Mode → Configure Web Browsing → Excluded Safari Websites',
      )
    }
  })

  it('throws EngineUnavailable when Web Workers are missing', () => {
    const env = healthyEnv()
    env.Worker = undefined
    expect(() => createEngineHost(ENGINE_ID, env)).toThrow(EngineUnavailable)
    try {
      createEngineHost(ENGINE_ID, env)
    } catch (e) {
      expect(e).toBeInstanceOf(EngineUnavailable)
      expect((e as EngineUnavailable).missing).toEqual(['worker'])
      expect((e as Error).message).toContain('Web Workers')
    }
  })

  it('does not throw when WebAssembly and Worker are present (even without spawning a worker)', () => {
    const host = createEngineHost(ENGINE_ID, healthyEnv())
    expect(host.running).toBe(false)
  })
})
