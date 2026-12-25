export type MissingCapability = 'wasm' | 'worker' | 'crypto'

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

/**
 * Checks whether the browser supports the primitives chessreview needs before mounting the app or
 * spawning engine workers. Pure and synchronous so an unsupported browser gets an immediate message
 * instead of a blank screen or a 20-second engine handshake timeout.
 */
export function checkCapabilities(env: CapabilityEnv = globalThis): MissingCapability[] {
  const missing: MissingCapability[] = []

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

  if (typeof env.crypto?.subtle?.digest !== 'function') {
    missing.push('crypto')
  }

  return missing
}
