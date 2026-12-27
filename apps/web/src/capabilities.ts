export type EngineCapability = 'wasm' | 'worker'
export type MissingCapability = EngineCapability | 'crypto'

export interface CapabilityEnv {
  WebAssembly?: {
    Module?: typeof WebAssembly.Module
    instantiate?: typeof WebAssembly.instantiate
  }
  Worker?: unknown
  crypto?: {
    subtle?: {
      digest?: unknown
    }
  }
}

/** Valid 8-byte empty WebAssembly binary header (`\0asm` version 1). */
const MINIMAL_WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])

/** Derived from `dist/` and unguarded runtime APIs (see README.md). */
export const SUPPORTED_BROWSERS = 'Safari / iOS 16.4+, Chrome or Edge 111+, or Firefox 121+'

export const CAPABILITY_LABELS: Record<MissingCapability, string> = {
  wasm: 'WebAssembly (needed to run Stockfish in the browser)',
  worker: 'Web Workers (needed to run the engine without freezing the page)',
  crypto: 'Web Crypto (crypto.subtle, needed to identify reviews securely)',
}

/** Checks only the capabilities needed to run Stockfish (WebAssembly and Web Workers). */
export function missingEngineCapabilities(env: CapabilityEnv = globalThis): EngineCapability[] {
  const missing: EngineCapability[] = []

  const wasm = env.WebAssembly
  if (
    typeof wasm !== 'object' ||
    wasm === null ||
    typeof wasm.Module !== 'function' ||
    typeof wasm.instantiate !== 'function'
  ) {
    missing.push('wasm')
  } else {
    try {
      new wasm.Module(MINIMAL_WASM)
    } catch {
      missing.push('wasm')
    }
  }

  if (typeof env.Worker !== 'function') {
    missing.push('worker')
  }

  return missing
}

/**
 * Checks whether the browser supports the primitives chessreview needs. Pure and synchronous so
 * unsupported contexts get an immediate message instead of hanging on engine startup.
 */
export function checkCapabilities(env: CapabilityEnv = globalThis): MissingCapability[] {
  const missing: MissingCapability[] = [...missingEngineCapabilities(env)]
  if (typeof env.crypto?.subtle?.digest !== 'function') {
    missing.push('crypto')
  }
  return missing
}

/**
 * Plain-language reason and recovery steps when the chess engine cannot run in this browser.
 * Shared across the Home notice and every in-place error (review start, live eval, Train, download).
 */
export function engineUnavailableDetail(missing: readonly EngineCapability[]): string {
  if (missing.includes('wasm')) {
    const what = missing.includes('worker') ? 'WebAssembly and Web Workers are' : 'WebAssembly is'
    return `${what} unavailable or blocked here — most likely iOS Lockdown Mode. On iPhone or iPad, allow this site in Safari’s aA menu → Website Settings → Lockdown Mode off, or Settings → Privacy & Security → Lockdown Mode → Configure Web Browsing → Excluded Safari Websites.`
  }
  return `Web Workers are unavailable in this browser. Supported browsers: ${SUPPORTED_BROWSERS}.`
}

export function engineUnavailableMessage(missing: readonly EngineCapability[]): string {
  return `The chess engine can’t run in this browser. ${engineUnavailableDetail(missing)}`
}

/** Thrown at the engine choke point when WebAssembly or Web Workers are unavailable. */
export class EngineUnavailable extends Error {
  override name = 'EngineUnavailable'
  constructor(readonly missing: readonly EngineCapability[]) {
    super(engineUnavailableMessage(missing))
  }
}

/** Throws `EngineUnavailable` if Stockfish cannot run in `env`. */
export function assertEngineAvailable(env: CapabilityEnv = globalThis): void {
  const missing = missingEngineCapabilities(env)
  if (missing.length > 0) throw new EngineUnavailable(missing)
}
