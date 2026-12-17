/**
 * Hooks tab unload and revival transitions onto an EventTarget (`window` / `globalThis`).
 *
 * A persisted `pagehide` enters bfcache with workers intact and is ignored. A real
 * (non-persisted) `pagehide` calls `unload` once; if the document somehow stays alive
 * and later receives `pageshow`, `revive` is called once so the app can recover via reload.
 */
export function installPageLifecycle(
  target: EventTarget,
  hooks: { unload(): void; revive(): void },
): () => void {
  let unloaded = false
  let revived = false

  const onHide = (e: Event) => {
    if ((e as { persisted?: boolean }).persisted === true) return
    if (unloaded) return
    unloaded = true
    hooks.unload()
  }

  const onShow = () => {
    if (!unloaded || revived) return
    revived = true
    hooks.revive()
  }

  target.addEventListener('pagehide', onHide)
  target.addEventListener('pageshow', onShow)
  return () => {
    target.removeEventListener('pagehide', onHide)
    target.removeEventListener('pageshow', onShow)
  }
}
