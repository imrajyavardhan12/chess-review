import { ReviewFileError } from '@chessreview/core'
import { useEffect, useRef, useState } from 'react'
import { useAsync } from './hooks'
import { clearFactsCache } from './insight-facts'
import { getReviewService } from './services'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * Local storage manager: export/restore full device backups (reviews + Train puzzles),
 * clear the position cache, or wipe all browser data. Nothing is ever uploaded.
 */
export function DataDialog({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [tick, setTick] = useState(0)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)

  const stats = useAsync(`data-stats|${tick}`, async () => (await getReviewService()).stats()).value

  useEffect(() => {
    const d = ref.current!
    if (!d.open) d.showModal()
  }, [])

  const bump = () => {
    setTick((n) => n + 1)
    onChanged()
  }

  async function downloadBackup() {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const text = await (await getReviewService()).exportDeviceBackup()
      const date = new Date().toISOString().slice(0, 10)
      const blob = new Blob([text], { type: 'application/json' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `chessreview-backup-${date}.json`
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 1000)
      setNotice('Backup downloaded.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not export backup.')
    } finally {
      setBusy(false)
    }
  }

  async function restoreFile(file: File) {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await (await getReviewService()).restoreDeviceBackup(await file.text())
      clearFactsCache()
      const notes = [
        res.rebuiltReviews ? `${plural(res.rebuiltReviews, 'older review')} updated to current rules` : '',
        res.skippedReviews ? `${plural(res.skippedReviews, 'pre-v4 review')} skipped` : '',
      ].filter(Boolean)
      const detail = notes.length ? ` (${notes.join(', ')})` : ''
      setNotice(`Restored ${plural(res.reviews, 'review')} and ${plural(res.puzzles, 'puzzle')}${detail}.`)
      bump()
    } catch (e) {
      setError(e instanceof ReviewFileError || e instanceof Error ? e.message : 'Could not restore backup.')
    } finally {
      setBusy(false)
    }
  }

  async function clearCache() {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await (await getReviewService()).clearEvals()
      setNotice('Cleared cached engine evaluations.')
      bump()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not clear cached evaluations.')
    } finally {
      setBusy(false)
    }
  }

  async function wipeAll() {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await (await getReviewService()).clearAll()
      clearFactsCache()
      setConfirmClear(false)
      setNotice('Cleared all stored reviews, puzzles and cached positions.')
      bump()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not clear device data.')
    } finally {
      setBusy(false)
    }
  }

  const hasData = (stats?.reviews ?? 0) + (stats?.puzzles ?? 0) > 0
  const hasAnything = hasData || (stats?.evals ?? 0) > 0

  return (
    <dialog ref={ref} className="engine-dialog" aria-labelledby="data-title" onClose={onClose}>
      <h2 id="data-title">Your data on this device</h2>
      <p>
        Reviews, Train puzzles and cached engine positions live only in this browser. Export a backup to move
        your reviews and puzzle schedule to another browser or device.
      </p>
      {stats && (
        <p className="muted nums">
          {plural(stats.reviews, 'review')} · {plural(stats.puzzles, 'puzzle')} ·{' '}
          {plural(stats.evals, 'cached position')}
        </p>
      )}
      {notice && (
        <p role="status" className="muted">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}

      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        aria-label="Backup file"
        className="sr-only"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) void restoreFile(f)
          e.target.value = ''
        }}
      />

      <div className="dialog-actions">
        {confirmClear ? (
          <>
            <button className="ghost" disabled={busy} onClick={() => setConfirmClear(false)}>
              Cancel
            </button>
            <button className="primary" disabled={busy} onClick={() => void wipeAll()}>
              Confirm clear all
            </button>
          </>
        ) : (
          <>
            <button className="secondary" disabled={busy || !hasData} onClick={() => void downloadBackup()}>
              Export backup
            </button>
            <button className="secondary" disabled={busy} onClick={() => fileRef.current?.click()}>
              Restore backup
            </button>
            {(stats?.evals ?? 0) > 0 && (
              <button className="ghost" disabled={busy} onClick={() => void clearCache()}>
                Clear position cache
              </button>
            )}
            {hasAnything && (
              <button className="ghost" disabled={busy} onClick={() => setConfirmClear(true)}>
                Clear all data
              </button>
            )}
            <button className="primary" onClick={onClose}>
              Done
            </button>
          </>
        )}
      </div>
    </dialog>
  )
}
