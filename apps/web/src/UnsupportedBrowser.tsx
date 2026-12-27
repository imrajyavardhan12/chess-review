import { BrandMark } from './icons'
import { CAPABILITY_LABELS, SUPPORTED_BROWSERS, type MissingCapability } from './capabilities'

/**
 * Full-page notice shown before mounting the app when `crypto.subtle` is unavailable (typically
 * an insecure `http://` origin), because reviews cannot be keyed without it.
 */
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
            chessreview runs directly on your device with no server. This browser is missing or blocking:
          </p>
          <ul className="unsupported-list">
            {missing.map((item) => (
              <li key={item}>{CAPABILITY_LABELS[item]}</li>
            ))}
          </ul>
          {hasCrypto && (
            <p className="unsupported-note">
              <strong>Opening over HTTP:</strong> browsers only expose <code>crypto.subtle</code> on HTTPS
              sites (or <code>localhost</code>). Open chessreview over <code>https://</code>.
            </p>
          )}
          {hasWasm && (
            <p className="unsupported-note">
              <strong>On iPhone or iPad:</strong> Lockdown Mode disables WebAssembly. Allow this site in
              Safari’s <em>aA</em> menu → <em>Website Settings</em> → <em>Lockdown Mode</em> off, or{' '}
              <em>
                Settings → Privacy &amp; Security → Lockdown Mode → Configure Web Browsing → Excluded Safari
                Websites
              </em>
              .
            </p>
          )}
          <p className="muted unsupported-note">Supported browsers: {SUPPORTED_BROWSERS}.</p>
        </section>
      </main>
    </>
  )
}
