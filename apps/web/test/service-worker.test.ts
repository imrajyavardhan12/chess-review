import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'

const SW_PATH = fileURLToPath(new URL('../sw/service-worker.js', import.meta.url))

describe('service worker precaching', () => {
  it('installs precache entries with cache: "reload" so unhashed engine files bypass the HTTP cache', async () => {
    const files = ['./', 'engine/stockfish-19-lite-single.js', 'engine/stockfish-19-lite-single.wasm']
    const source = `const VERSION = 'test'\nconst FILES = ${JSON.stringify(files)}\n${readFileSync(SW_PATH, 'utf8')}`
    const listeners = new Map<string, (e: unknown) => void>()
    const added: unknown[] = []

    const self = {
      location: { href: 'https://chessreview.example/sw.js' },
      registration: { scope: 'https://chessreview.example/' },
      addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
      clients: { claim: async () => undefined },
      skipWaiting: async () => undefined,
    }
    const caches = {
      open: async () => ({
        addAll: async (items: unknown[]) => {
          added.push(...items)
        },
      }),
    }
    class FakeRequest {
      readonly url: string
      readonly cache: string
      constructor(url: string, init?: { cache?: string }) {
        this.url = url
        this.cache = init?.cache ?? 'default'
      }
    }

    runInNewContext(source, { self, caches, URL, Request: FakeRequest })
    const onInstall = listeners.get('install')
    expect(onInstall).toBeDefined()
    let pending: Promise<unknown> | undefined
    onInstall!({ waitUntil: (p: Promise<unknown>) => (pending = p) })
    await pending

    expect(added).toHaveLength(files.length)
    for (const [i, item] of added.entries()) {
      expect(item).toBeInstanceOf(FakeRequest)
      expect((item as FakeRequest).url).toBe(files[i])
      expect((item as FakeRequest).cache).toBe('reload')
    }
  })
})
