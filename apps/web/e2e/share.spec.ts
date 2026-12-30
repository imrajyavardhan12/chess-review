import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

const LEGAL = `[White "Legal"]
[Black "Saint Brie"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. Bc4 Bg4 4. Nc3 g6 5. Nxe5 Bxd1 6. Bxf7+ Ke7 7. Nd5# 1-0`

function watchForProblems(page: Page) {
  const problems: string[] = []
  page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()}`))
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  void page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) =>
      console.error(`CSP ${e.violatedDirective} blocked ${e.blockedURI}`),
    )
  })
  return problems
}

test('shares a review in the URL fragment, opens on another device with zero engine work, and saves locally', async ({
  page,
  browser,
}) => {
  const problems = watchForProblems(page)
  // Force the inline link fallback so the test reads the exact URL regardless of clipboard permissions.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: () => Promise.reject(new Error('denied')) },
      configurable: true,
    })
  })

  await page.goto('/')
  await page.getByText('Paste a PGN instead').click()
  await page.getByLabel('PGN').fill(LEGAL)
  await page.getByRole('button', { name: 'Review PGN' }).click()
  await expect(page.locator('.review')).toBeVisible()

  // Jump to 5...Bxd1?? (ply 10), then copy the share link from Report.
  await page.getByRole('button', { name: /^Bxd1/ }).click()
  await page.getByRole('tab', { name: 'Report' }).click()
  await page.getByRole('button', { name: 'Copy share link' }).click()
  const shareUrl = await page.getByLabel('Share link').inputValue()
  expect(shareUrl).toMatch(/#\/share\/[A-Za-z0-9_-]+\?ply=10$/)
  expect(problems).toEqual([])

  // Open on a fresh device (empty IndexedDB): must reconstruct with ZERO Stockfish requests.
  const other = await browser.newContext()
  const fresh = await other.newPage()
  const freshProblems = watchForProblems(fresh)
  const engineRequests: string[] = []
  fresh.on('request', (r) => r.url().includes('/engine/') && engineRequests.push(r.url()))

  await fresh.goto(shareUrl)
  await expect(fresh.locator('.review')).toBeVisible()
  await expect(fresh.getByRole('heading', { level: 1 })).toHaveText('Legal vs Saint Brie')
  await expect(fresh.locator('.comment')).toContainText(
    'Blunder. Allows a forced mate in 2, starting with Bxf7+.',
  )
  await expect(fresh.getByText('Shared review · carried in the link, nothing was uploaded.')).toBeVisible()
  expect(engineRequests).toEqual([])

  // Accessible in light and dark themes, and fits a 390 px phone without sideways scrolling.
  // Disable CSS transitions so axe does not sample colours mid-fade during the 0.12 s theme switch.
  await fresh.emulateMedia({ reducedMotion: 'reduce' })
  for (const theme of ['light', 'dark'] as const) {
    await fresh.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    const axe = await new AxeBuilder({ page: fresh })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(axe.violations.map((v) => `${theme}: ${v.id} ${v.help}`)).toEqual([])
  }
  await fresh.setViewportSize({ width: 390, height: 844 })
  expect(await fresh.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  // Save to this device -> switches to canonical #/review/<id>?ply=10 and survives reload without engine.
  await fresh.getByRole('button', { name: 'Save to this device' }).click()
  await expect(fresh).toHaveURL(/#\/review\/[a-f0-9]+\?ply=10$/)
  await fresh.reload()
  await expect(fresh.locator('.review')).toBeVisible()
  await expect(fresh.locator('.comment')).toContainText('Allows a forced mate in 2')
  expect(engineRequests).toEqual([])
  expect(freshProblems).toEqual([])
  await other.close()
})

test('explains cleanly when a share link is corrupted or truncated', async ({ page }) => {
  await page.goto('/#/share/not-a-valid-compressed-payload')
  await expect(page.getByRole('alert')).toContainText('This share link can’t be opened')
  await expect(page.getByRole('link', { name: 'Back to your games' })).toHaveAttribute('href', '#/')
})

/** Total number of stored rows across every object store in the `chessreview` IndexedDB database. */
function totalIndexedDbRows(page: Page) {
  return page.evaluate(
    () =>
      new Promise<Record<string, number>>((resolve, reject) => {
        const req = indexedDB.open('chessreview')
        req.onerror = () => reject(req.error ?? new Error('indexedDB open failed'))
        req.onsuccess = () => {
          const db = req.result
          const names = [...db.objectStoreNames]
          if (names.length === 0) {
            db.close()
            resolve({})
            return
          }
          const tx = db.transaction(names, 'readonly')
          const counts: Record<string, number> = {}
          tx.onerror = () => reject(tx.error ?? new Error('transaction failed'))
          tx.oncomplete = () => {
            db.close()
            resolve(counts)
          }
          for (const name of names) {
            const c = tx.objectStore(name).count()
            c.onsuccess = () => {
              counts[name] = c.result
            }
          }
        }
      }),
  )
}

test('opens the bundled sample review from Home with zero engine work and writes nothing to IndexedDB until saved', async ({
  page,
}) => {
  const problems = watchForProblems(page)
  const engineRequests: string[] = []
  page.on('request', (r) => r.url().includes('/engine/') && engineRequests.push(r.url()))

  await page.goto('/')
  await expect(page.getByRole('link', { name: 'Open this sample review' })).toHaveAttribute(
    'href',
    '#/sample',
  )
  await page.getByRole('link', { name: 'Open this sample review' }).click()

  await expect(page).toHaveURL(/#\/sample$/)
  await expect(page.locator('.review')).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Kasparov, Garry vs Topalov, Veselin')

  // 24. Rxd4 is marked Brilliant.
  await page.getByRole('button', { name: /^Rxd4/ }).click()
  await expect(page.locator('.comment h2')).toHaveText('24. Rxd4')
  await expect(page.locator('.comment')).toContainText('Brilliant.')

  // Deep-linking with ?ply=47 opens directly on 24. Rxd4.
  await page.goto('/#/sample?ply=47')
  await expect(page.locator('.comment h2')).toHaveText('24. Rxd4')
  await expect(page.locator('.comment')).toContainText('Brilliant.')

  // Nothing was written to IndexedDB while browsing the sample.
  const beforeSave = await totalIndexedDbRows(page)
  expect(Object.values(beforeSave).every((n) => n === 0)).toBe(true)
  expect(engineRequests).toEqual([])

  // Accessible in light and dark themes, and fits 390 px without horizontal overflow.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    const axe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(axe.violations.map((v) => `${theme}: ${v.id} ${v.help}`)).toEqual([])
  }
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  // Pressing Save persists the review and switches to its canonical #/review/<id> route.
  await page.getByRole('button', { name: 'Save to this device' }).click()
  await expect(page).toHaveURL(/#\/review\/[a-f0-9]+\?ply=47$/)
  const afterSave = await totalIndexedDbRows(page)
  expect(afterSave.reviews).toBe(1)
  expect(afterSave.meta).toBe(1)
  expect(engineRequests).toEqual([])
  expect(problems).toEqual([])
})

test('opens the bundled sample review with WebAssembly removed (Lockdown Mode) and writes nothing to IndexedDB', async ({
  page,
}) => {
  const problems = watchForProblems(page)
  const engineRequests: string[] = []
  page.on('request', (r) => r.url().includes('/engine/') && engineRequests.push(r.url()))
  await page.addInitScript(() => {
    delete (globalThis as { WebAssembly?: unknown }).WebAssembly
  })

  await page.goto('/')
  await expect(page.locator('.engine-notice')).toBeVisible()
  await page.locator('.sample-plot').click()

  await expect(page).toHaveURL(/#\/sample$/)
  await expect(page.locator('.review')).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Kasparov, Garry vs Topalov, Veselin')
  await page.getByRole('button', { name: /^Rxd4/ }).click()
  await expect(page.locator('.comment h2')).toHaveText('24. Rxd4')
  await expect(page.locator('.comment')).toContainText('Brilliant.')

  const rows = await totalIndexedDbRows(page)
  expect(Object.values(rows).every((n) => n === 0)).toBe(true)
  expect(engineRequests).toEqual([])
  expect(problems).toEqual([])
})
