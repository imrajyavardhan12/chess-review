import {
  ShareLinkError,
  packSharePayload,
  unpackSharePayload,
  type OpeningBook,
  type Review,
} from '@chessreview/core'

/** Max URL token length (base64url chars): ~12 KB compressed, well beyond even 200-move games. */
export const MAX_SHARE_TOKEN_CHARS = 16_384
/** Hard cap on decompressed bytes to defeat deflate zip-bombs in crafted links. */
export const MAX_DECOMPRESSED_BYTES = 512 * 1024

const BASE64URL = /^[A-Za-z0-9_-]+$/

export function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromBase64Url(token: string): Uint8Array<ArrayBuffer> {
  if (!token || !BASE64URL.test(token)) {
    throw new ShareLinkError('This share link can’t be opened: the link is incomplete or corrupted.')
  }
  const padded = token.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (token.length % 4)) % 4)
  let binary: string
  try {
    binary = atob(padded)
  } catch {
    throw new ShareLinkError('This share link can’t be opened: the link is incomplete or corrupted.')
  }
  const out = new Uint8Array(new ArrayBuffer(binary.length))
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

async function readBounded(readable: ReadableStream<Uint8Array>, maxBytes: number): Promise<Uint8Array> {
  const reader = readable.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new ShareLinkError('This share link can’t be opened: the link data is too large.')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}

async function pipeStream(
  input: Uint8Array<ArrayBuffer>,
  transform: TransformStream<BufferSource, Uint8Array>,
  maxOutBytes: number,
): Promise<Uint8Array> {
  const writer = transform.writable.getWriter()
  // Read and write concurrently so backpressure never stalls on streams larger than the internal buffer.
  const writeDone = writer
    .write(input)
    .then(() => writer.close())
    .catch((e: unknown) => (e instanceof Error ? e : new Error(String(e))))
  const out = await readBounded(transform.readable, maxOutBytes)
  const writeErr = await writeDone
  if (writeErr !== undefined) throw writeErr
  return out
}

export async function deflateRaw(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  if (typeof CompressionStream === 'undefined') {
    throw new ShareLinkError('This browser does not support creating share links.')
  }
  return pipeStream(bytes, new CompressionStream('deflate-raw'), MAX_DECOMPRESSED_BYTES)
}

export async function inflateRaw(
  bytes: Uint8Array<ArrayBuffer>,
  maxBytes = MAX_DECOMPRESSED_BYTES,
): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new ShareLinkError('This browser does not support opening share links.')
  }
  try {
    return await pipeStream(bytes, new DecompressionStream('deflate-raw'), maxBytes)
  } catch (e) {
    if (e instanceof ShareLinkError) throw e
    throw new ShareLinkError('This share link can’t be opened: the link is incomplete or corrupted.')
  }
}

/** Compresses a review into a URL-safe base64 token suitable for `#/share/<token>`. */
export async function encodeShareToken(pgn: string, review: Review): Promise<string> {
  const json = JSON.stringify(packSharePayload(pgn, review))
  const encoded = new TextEncoder().encode(json)
  const copy = new Uint8Array(new ArrayBuffer(encoded.byteLength))
  copy.set(encoded)
  const compressed = await deflateRaw(copy)
  const token = toBase64Url(compressed)
  if (token.length > MAX_SHARE_TOKEN_CHARS) {
    throw new ShareLinkError('This game is too long for a share link. Download the Review file instead.')
  }
  return token
}

/** Decompresses, validates and reconstructs a review from a `#/share/<token>` fragment. */
export async function decodeShareToken(
  token: string,
  loadBook: () => Promise<OpeningBook>,
  maxBytes = MAX_DECOMPRESSED_BYTES,
): Promise<{ id: string; pgn: string; review: Review }> {
  if (!token || token.length > MAX_SHARE_TOKEN_CHARS) {
    throw new ShareLinkError('This share link can’t be opened: the link is incomplete or too long.')
  }
  const inflated = await inflateRaw(fromBase64Url(token), maxBytes)
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(inflated))
  } catch {
    throw new ShareLinkError('This share link can’t be opened: the link data is corrupted.')
  }
  return unpackSharePayload(parsed, await loadBook())
}

/** Full shareable URL (`<origin><pathname>#/share/<token>[?ply=<n>]`). */
export async function shareUrlFor(pgn: string, review: Review, baseHref: string, ply = 0): Promise<string> {
  const token = await encodeShareToken(pgn, review)
  const u = new URL(baseHref)
  u.search = ''
  u.hash = `#/share/${token}${ply > 0 ? `?ply=${ply}` : ''}`
  return u.href
}
