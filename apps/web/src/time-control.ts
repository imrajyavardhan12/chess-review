/** Formats a chess.com / Lichess time control string (e.g. `600+5`, `180`, `1/86400`) for the game list. */
export function timeControl(tc: string): string {
  const s = tc.trim()
  if (!s || s === '-' || s === '?') return ''
  if (s.includes('/')) return 'Daily'
  const m = /^(\d+)(?:\+(\d+))?$/.exec(s)
  if (!m) return ''
  const base = Number(m[1])
  const inc = m[2] ? Number(m[2]) : 0
  if (base === 0 && inc === 0) return ''
  const mins = base / 60
  return `${Number.isInteger(mins) ? mins : mins.toFixed(1)}${inc ? `+${inc}` : ''} min`
}
