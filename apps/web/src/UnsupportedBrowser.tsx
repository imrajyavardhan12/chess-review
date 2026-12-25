import { BrandMark } from './icons'
import { CAPABILITY_LABELS, SUPPORTED_BROWSERS, type MissingCapability } from './capabilities'

/** Full-page notice shown before mounting the app when required browser features are unavailable. */
export function UnsupportedBrowser({ missing }: { missing: readonly MissingCapability[] }) {
  const hasWasm = missing.includes('wasm')
  const hasCrypto = missing.includes('crypto')

  return (
    <>
      <header className="appbar">
        <span className="brand">
          <BrandMark />
          <span className="brand-name">chessreview</span>
        </span>
      </header>
      <main className="page narrow">
        <section className="progress unsupported" role="alert">
          <h1>This browser can’t run chessreview</h1>
          <p className="muted">
            chessreview runs Stockfish directly on your device with no server. This browser is missing or
            blocking:
          </p>
          <ul className="unsupported-list">
            {missing.map((item) => (
              <li key={item}>{CAPABILITY_LABELS[item]}</li>
            ))}
          </ul>
          {hasWasm && (
            <p className="unsupported-note">
              <strong>On iPhone or iPad:</strong> Lockdown Mode disables WebAssembly. You can exclude this
              site in{' '}
              <em>
                Settings → Privacy &amp; Security → Lockdown Mode → Configure Web Browsing → Excluded Safari
                Websites
              </em>{' '}
              (or Safari’s <em>aA</em> menu → <em>Website Settings</em>), or check that no content blocker is
              disabling WebAssembly.
            </p>
          )}
          {hasCrypto && (
            <p className="unsupported-note">
              <strong>Opening over HTTP:</strong> browsers only expose <code>crypto.subtle</code> on HTTPS
              sites (or <code>localhost</code>). Open chessreview over <code>https://</code>.
            </p>
          )}
          <p className="muted unsupported-note">
            Supported browsers: {SUPPORTED_BROWSERS} (with WebAssembly enabled).
          </p>
        </section>
      </main>
    </>
  )
}
