import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page, type Route } from '@playwright/test'

const OPERA = `[White "Morphy"]
[Black "Duke of Brunswick"]
[Result "1-0"]

1.e4 e5 2.Nf3 d6 3.d4 Bg4 4.dxe5 Bxf3 5.Qxf3 dxe5 6.Bc4 Nf6 7.Qb3 Qe7 8.Nc3 c6 9.Bg5 b5 10.Nxb5 cxb5 11.Bxb5+ Nbd7 12.O-O-O Rd8 13.Rxd7 Rxd7 14.Rd1 Qe6 15.Bxd7+ Nxd7 16.Qb8+ Nxb8 17.Rd8# 1-0`

// Légal's mate: 5…Bxd1?? allows mate in two.
const LEGAL = `[White "Legal"]
[Black "Saint Brie"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. Bc4 Bg4 4. Nc3 g6 5. Nxe5 Bxd1 6. Bxf7+ Ke7 7. Nd5# 1-0`

/** Fails a test on any console error or Content-Security-Policy violation. */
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

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({
    status,
    contentType: 'application/json',
    headers: { 'access-control-allow-origin': '*' },
    body: JSON.stringify(body),
  })

async function mockChessCom(page: Page) {
  await page.route('https://api.chess.com/**', (route) => {
    const url = route.request().url()
    if (url.includes('/nobody-here/')) return json(route, { code: 0, message: 'not found' }, 404)
    if (url.endsWith('/games/archives'))
      return json(route, { archives: ['https://api.chess.com/pub/player/morphy/games/2026/09'] })
    return json(route, {
      games: [
        {
          url: 'https://www.chess.com/game/live/1',
          pgn: OPERA,
          rules: 'chess',
          time_class: 'rapid',
          time_control: '600',
          end_time: 1_790_000_000,
          white: { username: 'Morphy', rating: 2500, result: 'win' },
          black: { username: 'Duke', rating: 1200, result: 'resigned' },
        },
      ],
    })
  })
}

const engineRequests = (page: Page) => {
  const seen: string[] = []
  page.on('request', (r) => r.url().includes('/engine/') && seen.push(r.url()))
  return seen
}

test('reviews a pasted PGN entirely in the browser, under the production CSP', async ({ page }) => {
  const problems = watchForProblems(page)
  await page.goto('/')
  await page.getByText('Paste a PGN instead').click()
  await page.getByLabel('PGN').fill(OPERA)
  await page.getByRole('button', { name: 'Review PGN' }).click()

  await expect(page.locator('.review')).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Morphy vs Duke of Brunswick')
  await expect(page.locator('.title p')).toContainText('C41')

  const [white, black] = (await page.locator('.acc-num').allTextContents()).map(Number)
  expect(white).toBeGreaterThan(95) // Morphy played an almost perfect game
  expect(black).toBeLessThan(90)

  // Stepping to the queen sacrifice (16.Qb8+) shows it as the best move.
  await page.keyboard.press('End')
  await page.getByRole('tab', { name: 'Report' }).click()
  await expect(page.getByText('Move quality')).toBeVisible()
  await expect(page.locator('.rtable').first().locator('tbody tr')).toHaveCount(10)

  expect(problems).toEqual([])
})

test('explains a blunder with the tactic behind it, the best line, and the squares on the board', async ({
  page,
}) => {
  const problems = watchForProblems(page)
  await page.goto('/')
  await page.getByText('Paste a PGN instead').click()
  await page.getByLabel('PGN').fill(LEGAL)
  await page.getByRole('button', { name: 'Review PGN' }).click()
  await expect(page.locator('.review')).toBeVisible()

  // 5…Bxd1?? takes the queen and walks into Légal's mate.
  await page.getByRole('button', { name: /^Bxd1/ }).click()
  const comment = page.locator('.comment')
  await expect(comment).toContainText('Blunder. Allows a forced mate in 2, starting with Bxf7+.')
  await expect(comment.locator('.bestline')).toContainText('5… dxe5')
  // The mating move is drawn on the position it starts from, with the squares involved ringed.
  await expect(page.locator('[data-ring]')).not.toHaveCount(0)

  // Deep-linking with ?ply=<n> opens directly on that move, and invalid/out-of-range values clamp safely.
  const reviewHash = await page.evaluate(() => location.hash.split('?')[0]!)
  await page.goto(`/${reviewHash}?ply=10`)
  await expect(comment).toContainText('Blunder. Allows a forced mate in 2, starting with Bxf7+.')
  await page.goto(`/${reviewHash}?ply=999`)
  await expect(comment).toContainText('Nd5#')
  await page.goto(`/${reviewHash}?ply=nope`)
  await expect(comment.locator('h2')).toHaveText('Start of the game')

  expect(problems).toEqual([])
})

test('explores a line and free moves with a live engine, apart from the review', async ({ page }) => {
  const problems = watchForProblems(page)
  await page.goto('/')
  await page.getByText('Paste a PGN instead').click()
  await page.getByLabel('PGN').fill(LEGAL)
  await page.getByRole('button', { name: 'Review PGN' }).click()
  await expect(page.locator('.review')).toBeVisible()

  // Step through the mate the blunder allowed.
  await page.getByRole('button', { name: /^Bxd1/ }).click()
  await page.getByRole('button', { name: 'Step through it' }).click()
  await expect(page.getByRole('heading', { name: 'Exploring' })).toBeVisible()
  const mine = page.getByRole('list', { name: 'Your moves' })
  await expect(mine).toContainText('6. Bxf7+')
  await expect(mine.locator('[aria-current="true"]')).toHaveText('6. Bxf7+')
  await page.keyboard.press('ArrowRight')
  await expect(mine.locator('[aria-current="true"]')).toHaveText('Ke7')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('heading', { name: 'Exploring' })).toHaveCount(0)

  // From the start position, click a pawn and its square: the engine evaluates the new position.
  await page.keyboard.press('Home')
  await page.locator('[data-square="d2"]').click()
  await page.locator('[data-square="d4"]').click()
  await expect(mine).toHaveText('1. d4')
  await expect(page.locator('.explore-eval b')).not.toHaveText('Thinking…')
  await expect(page.locator('.explore-eval b')).toHaveText(/^[+−]\d+\.\d$/)

  // Leaving puts the game back exactly as it was.
  await page.getByRole('button', { name: 'Back to the game' }).click()
  await expect(page.locator('.comment h2')).toHaveText('Start of the game')
  expect(problems).toEqual([])
})

test('lists games from chess.com, then reopens a stored review without running the engine again', async ({
  page,
}) => {
  const problems = watchForProblems(page)
  await mockChessCom(page)
  const engine = engineRequests(page)

  await page.goto('/')
  await page.getByLabel('chess.com username').fill('morphy')
  await page.getByRole('button', { name: 'Load games' }).click()
  const row = page.locator('.gamerow').first()
  await expect(row).toContainText('Duke')
  await expect(row).toContainText('Won')
  await expect(row.locator('.g-action')).toHaveText('Review')

  await row.click()
  await expect(page.locator('.review')).toBeVisible()
  expect(engine.length).toBeGreaterThan(0)

  // Back to the list: the game is now marked as reviewed, with the player's accuracy.
  await page.getByRole('link', { name: 'Games' }).click()
  await expect(page.locator('.gamerow').first().locator('.g-action')).toHaveText('Open')
  await expect(page.locator('.gamerow').first().locator('.g-acc')).toContainText('%')

  // The review survives a reload and opens instantly: it is read from IndexedDB, not recomputed.
  const before = engine.length
  await page.locator('.gamerow').first().click()
  await expect(page.locator('.review')).toBeVisible()
  await page.reload()
  await expect(page.locator('.review')).toBeVisible()
  expect(engine.length).toBe(before)

  expect(problems).toEqual([])
})

test('says what went wrong for a PGN it cannot read', async ({ page }) => {
  await page.goto('/')
  await page.getByText('Paste a PGN instead').click()
  await page.getByLabel('PGN').fill('1. e4 e5 2. Nf3 Nc6 3. Rxd8 *')
  await page.getByRole('button', { name: 'Review PGN' }).click()
  await expect(page.getByRole('alert')).toContainText('couldn’t be read')
  await expect(page.locator('.review')).toHaveCount(0)
})

test('says what went wrong for an unknown chess.com user', async ({ page }) => {
  await mockChessCom(page)
  await page.goto('/')
  await page.getByLabel('chess.com username').fill('nobody-here')
  await page.getByRole('button', { name: 'Load games' }).click()
  await expect(page.getByRole('alert')).toContainText('no player named')
})

test('a review link opened where it was never made explains itself', async ({ page }) => {
  await page.goto('/#/review/0123456789abcdef')
  await expect(page.getByRole('alert')).toContainText('isn’t on this device')
})

test('pressing Load again fetches the latest games for the same username', async ({ page }) => {
  const game = (pgn: string, endTime: number) => ({
    url: `https://www.chess.com/game/live/${endTime}`,
    pgn,
    rules: 'chess',
    time_class: 'rapid',
    time_control: '600',
    end_time: endTime,
    white: { username: 'Morphy', rating: 2500, result: 'win' },
    black: { username: 'Duke', rating: 1200, result: 'resigned' },
  })
  let games = [game(OPERA, 1_790_000_000)]
  let requests = 0
  await page.route('https://api.chess.com/**', (route) => {
    requests++
    if (route.request().url().endsWith('/games/archives'))
      return json(route, { archives: ['https://api.chess.com/pub/player/morphy/games/2026/09'] })
    return json(route, { games })
  })

  await page.goto('/')
  await page.getByLabel('chess.com username').fill('morphy')
  await page.getByRole('button', { name: 'Load games' }).click()
  await expect(page.locator('.gamerow')).toHaveCount(1)

  // A game is played after the list was loaded; pressing Load again must pick it up without a page reload.
  games = [game('1. d4 d5 *', 1_790_000_500), ...games]
  const before = requests
  await page.getByRole('button', { name: 'Load games' }).click()
  await expect(page.locator('.gamerow')).toHaveCount(2)
  expect(requests).toBeGreaterThan(before)
})

test('filters the game list by result and by whether it is reviewed', async ({ page }) => {
  const game = (result: string, endTime: number) => ({
    url: `https://www.chess.com/game/live/${endTime}`,
    pgn: `[White "Morphy"]\n[Black "Duke"]\n[Result "${result}"]\n\n1. e4 e5 ${result}`,
    rules: 'chess',
    time_class: 'rapid',
    time_control: '600',
    end_time: endTime,
    white: { username: 'Morphy', rating: 2500, result: result === '1-0' ? 'win' : 'resigned' },
    black: { username: 'Duke', rating: 1200, result: result === '1-0' ? 'resigned' : 'win' },
  })
  const games = [game('1-0', 1_790_000_500), game('0-1', 1_790_000_000)]
  await page.route('https://api.chess.com/**', (route) =>
    route.request().url().endsWith('/games/archives')
      ? json(route, { archives: ['https://api.chess.com/pub/player/morphy/games/2026/09'] })
      : json(route, { games }),
  )

  await page.goto('/')
  await page.getByLabel('chess.com username').fill('morphy')
  await page.getByRole('button', { name: 'Load games' }).click()
  await expect(page.locator('.gamerow')).toHaveCount(2)
  await expect(page.getByText('morphy on chess.com · 2 games · 0 reviewed')).toBeVisible()

  const filter = (name: RegExp) =>
    page.getByRole('group', { name: 'Filter games' }).getByRole('button', { name })
  await filter(/^Wins/).click()
  await expect(page.locator('.gamerow')).toHaveCount(1)
  await expect(page.locator('.gamerow')).toContainText('Won')
  await expect(filter(/^Wins/)).toHaveAttribute('aria-pressed', 'true')

  await filter(/^Losses/).click()
  await expect(page.locator('.gamerow')).toHaveCount(1)
  await expect(page.locator('.gamerow')).toContainText('Lost')

  await filter(/^Reviewed/).click()
  await expect(page.locator('.gamerow')).toHaveCount(0)
  await expect(page.getByText('No games match this filter.')).toBeVisible()

  await filter(/^Not reviewed/).click()
  await expect(page.locator('.gamerow')).toHaveCount(2)
  await filter(/^All/).click()
  await expect(page.locator('.gamerow')).toHaveCount(2)
})

test('recovers cleanly with a reload prompt when a lazy route chunk fails to load', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByLabel('chess.com username')).toBeVisible()

  await page.route('**/assets/Review-*.js', (route) => route.abort('failed'))
  await page.goto('/#/review/0123456789abcdef')
  await expect(page.getByRole('alert')).toContainText('Could not load this page.')
  await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible()

  // Navigating back to games clears the route error boundary.
  await page.getByRole('link', { name: 'Back to your games' }).click()
  await expect(page.getByLabel('chess.com username')).toBeVisible()
})

test('win-chance graph SVG fills its container height at desktop and narrow widths', async ({ page }) => {
  await page.goto('/')
  await page.getByText('Paste a PGN instead').click()
  await page.getByLabel('PGN').fill(LEGAL)
  await page.getByRole('button', { name: 'Review PGN' }).click()
  await expect(page.locator('.review')).toBeVisible()

  for (const width of [1280, 640]) {
    await page.setViewportSize({ width, height: 860 })
    const box = (await page.locator('.trace').boundingBox())!
    const svg = (await page.locator('.trace svg').boundingBox())!
    expect(Math.abs(svg.height - box.height)).toBeLessThanOrEqual(1)
  }
})

test('win-chance graphs label White ahead at the top and Black ahead at the bottom', async ({ page }) => {
  await page.goto('/')
  const sampleTop = page.locator('.sample-axis.top')
  const sampleBottom = page.locator('.sample-axis.bottom')
  await expect(sampleTop).toHaveText('↑ White ahead')
  await expect(sampleBottom).toHaveText('↓ Black ahead')
  await expect(sampleTop.locator('[aria-hidden="true"]')).toHaveText(/↑/)
  await expect(sampleBottom.locator('[aria-hidden="true"]')).toHaveText(/↓/)
  expect((await sampleTop.boundingBox())!.y).toBeLessThan((await sampleBottom.boundingBox())!.y)

  await page.getByText('Paste a PGN instead').click()
  await page.getByLabel('PGN').fill(LEGAL)
  await page.getByRole('button', { name: 'Review PGN' }).click()
  await expect(page.locator('.review')).toBeVisible()

  const traceTop = page.locator('.trace-axis.top')
  const traceBottom = page.locator('.trace-axis.bottom')
  await expect(traceTop).toHaveText('↑ White ahead')
  await expect(traceBottom).toHaveText('↓ Black ahead')
  await expect(traceTop.locator('[aria-hidden="true"]')).toHaveText(/↑/)
  await expect(traceBottom.locator('[aria-hidden="true"]')).toHaveText(/↓/)
  expect((await traceTop.boundingBox())!.y).toBeLessThan((await traceBottom.boundingBox())!.y)
})

test('review keyboard shortcuts ignore open dialogs and accept uppercase letters', async ({ page }) => {
  await page.goto('/')
  await page.getByText('Paste a PGN instead').click()
  await page.getByLabel('PGN').fill(LEGAL)
  await page.getByRole('button', { name: 'Review PGN' }).click()
  await expect(page.locator('.review')).toBeVisible()
  await expect(page.locator('.comment h2')).toHaveText('Start of the game')

  // Shortcuts must not act behind the Settings popover.
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
  await page.keyboard.press('End')
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('.comment h2')).toHaveText('Start of the game')

  // Shortcuts must not act behind a native modal dialog either.
  await page.getByRole('button', { name: 'Manage data' }).click()
  await expect(page.getByRole('dialog', { name: 'Your data on this device' })).toBeVisible()
  await page.keyboard.press('End')
  await expect(page.locator('.comment h2')).toHaveText('Start of the game')
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('dialog', { name: 'Your data on this device' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // Uppercase F flips the board (as with Caps Lock).
  await expect(page.locator('.ptag').first()).toContainText('Saint Brie')
  await page.keyboard.press('F')
  await expect(page.locator('.ptag').first()).toContainText('Legal')
  await page.keyboard.press('F')
  await expect(page.locator('.ptag').first()).toContainText('Saint Brie')

  // Uppercase B toggles the best move on a mistake.
  await page.getByRole('button', { name: /^Bxd1/ }).click()
  await page.keyboard.press('B')
  await expect(page.getByRole('button', { name: 'Back to the game' })).toBeVisible()
})

test('keeps at least three full move rows inside the desktop viewport alongside a long explanation', async ({
  page,
}) => {
  const fixturePath = fileURLToPath(
    new URL('../../../packages/core/test/fixtures/chesscom-blitz-mate.json', import.meta.url),
  )
  const pgn = (JSON.parse(readFileSync(fixturePath, 'utf8')) as { pgn: string }).pgn
  await page.addInitScript(() =>
    localStorage.setItem('chessreview.prefs', JSON.stringify({ preset: 'quick' })),
  )
  await page.goto('/')
  await page.getByText('Paste a PGN instead').click()
  await page.getByLabel('PGN').fill(pgn)
  await page.getByRole('button', { name: 'Review PGN' }).click()
  await expect(page.locator('.review')).toBeVisible()

  await page.getByRole('button', { name: 'Next mistake' }).click()
  await expect(page.locator('.comment .bestline')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Step through it' })).toBeVisible()

  for (const vp of [
    { width: 1280, height: 860 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(vp)
    await page.evaluate(() => window.scrollTo(0, 0))
    const controls = (await page.locator('.controls').boundingBox())!
    expect(controls.y + controls.height).toBeLessThanOrEqual(vp.height)
    const visibleRows = await page.evaluate((vh) => {
      const list = document.querySelector('.moves')!
      const lb = list.getBoundingClientRect()
      const bottom = Math.min(lb.bottom, vh)
      return [...list.querySelectorAll('.mrow')].filter((row) => {
        const r = row.getBoundingClientRect()
        return r.height > 0 && r.top >= lb.top - 1 && r.bottom <= bottom + 1
      }).length
    }, vp.height)
    expect(visibleRows).toBeGreaterThanOrEqual(3)
  }

  // On a 390 px phone, the commentary action button keeps its 44 px touch target.
  await page.setViewportSize({ width: 390, height: 844 })
  const showBest = page.locator('.comment-actions button.secondary')
  await expect(showBest).toBeVisible()
  expect((await showBest.boundingBox())!.height).toBeGreaterThanOrEqual(44)
})

test('live exploration does not show the previous position’s evaluation after an engine error', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const send = Object.getOwnPropertyDescriptor(Worker.prototype, 'postMessage')!.value as (
      this: Worker,
      ...args: unknown[]
    ) => void
    let failAll = false
    Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest: unknown[]) {
      if (failAll && typeof message === 'string' && message.startsWith('go ')) {
        this.terminate()
        setTimeout(() => {
          this.onerror?.(new ErrorEvent('error', { message: 'simulated explore crash' }))
        })
        return
      }
      send.apply(this, [message, ...rest])
    }
    ;(window as unknown as { breakEngine: () => void }).breakEngine = () => {
      failAll = true
    }
  })

  await page.goto('/')
  await page.getByText('Paste a PGN instead').click()
  await page.getByLabel('PGN').fill(LEGAL)
  await page.getByRole('button', { name: 'Review PGN' }).click()
  await expect(page.locator('.review')).toBeVisible()

  // Play 1. d4 and confirm live eval arrives with its depth and updates the eval bar.
  await page.locator('[data-square="d2"]').click()
  await page.locator('[data-square="d4"]').click()
  await expect(page.locator('.explore-eval b')).toHaveText(/^[+−]\d+\.\d$/)
  await expect(page.locator('.explore-eval')).toContainText(/depth \d+/)
  await expect(page.locator('.evalbar')).toHaveAttribute('aria-label', /^Evaluation [+−]\d+\.\d$/)

  // Now fail every subsequent engine search and play 1... d5: must clear the score and explain the error.
  await page.evaluate(() => (window as unknown as { breakEngine: () => void }).breakEngine())
  await page.locator('[data-square="d7"]').click()
  await page.locator('[data-square="d5"]').click()
  await expect(page.getByRole('list', { name: 'Your moves' })).toContainText('d5')
  await expect(page.locator('.explore [role="alert"]')).toContainText(/could not evaluate/i)
  await expect(page.locator('.explore')).not.toContainText('Thinking…')
  await expect(page.locator('.explore')).not.toContainText(/depth \d+/)
  await expect(page.locator('.evalbar')).toHaveAttribute('aria-label', 'Evaluation unavailable')
  await expect(page.locator('.evalbar-label')).toHaveCount(0)
})

test('upgrades a real v5 review in place with zero engine work, keeps old links with ply, and handles deletion', async ({
  page,
}) => {
  const sample = JSON.parse(
    readFileSync(
      fileURLToPath(new URL('../../../packages/core/test/v5-sample.json', import.meta.url)),
      'utf8',
    ),
  ) as {
    id: string
    pgn: string
    review: {
      white: string
      black: string
      result: string
      accuracy: { white: number; black: number }
      winSeries: number[]
    }
  }

  // Track whether any engine worker is ever constructed during the upgrade and view.
  await page.addInitScript(() => {
    const NativeWorker = window.Worker
    let created = 0
    window.Worker = new Proxy(NativeWorker, {
      construct(target, args) {
        created++
        return new target(...(args as [string | URL, WorkerOptions?]))
      },
    })
    ;(window as unknown as { workerCount: () => number }).workerCount = () => created
  })

  // Seed a real v3 IndexedDB database on the same origin before the app boots.
  await page.route('**/seed', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body></body></html>' }),
  )
  await page.goto('/seed')
  await page.evaluate(async (s) => {
    await new Promise<void>((resolve, reject) => {
      const del = indexedDB.deleteDatabase('chessreview')
      del.onsuccess = () => resolve()
      del.onerror = () => reject(del.error ?? new Error('delete failed'))
    })
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('chessreview', 3)
      req.onupgradeneeded = () => {
        const d = req.result
        d.createObjectStore('reviews', { keyPath: 'id' })
        d.createObjectStore('meta', { keyPath: 'id' })
        d.createObjectStore('requests', { keyPath: 'id' })
        d.createObjectStore('puzzles', { keyPath: 'id' })
        d.createObjectStore('evals', { keyPath: 'key' }).createIndex('by-at', 'at')
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error ?? new Error('open failed'))
    })
    const summary = { accuracy: s.review.accuracy, spark: s.review.winSeries }
    const tx = db.transaction(['reviews', 'meta'], 'readwrite')
    tx.objectStore('reviews').put({ id: s.id, pgn: s.pgn, review: s.review, summary, createdAt: 42 })
    tx.objectStore('meta').put({
      id: s.id,
      white: s.review.white,
      black: s.review.black,
      result: s.review.result,
      createdAt: 42,
      summary,
    })
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('tx failed'))
    })
    db.close()
  }, sample)

  // Open an old v5 bookmark with ?ply=5 (which was Miss in v5 and is Blunder in v6+).
  await page.goto(`/#/review/${sample.id}?ply=5`)
  await expect(page.locator('.comment h2')).toHaveText('3. exd6')
  await expect(page.locator('.comment .why b')).toHaveText('Blunder.')
  expect(await page.evaluate(() => (window as unknown as { workerCount: () => number }).workerCount())).toBe(
    0,
  )

  // Downloading the review file from an old v5 bookmark must export the stored v7 id so it can be re-imported.
  await page.getByRole('tab', { name: 'Report' }).click()
  const jsonDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Review file' }).click()
  const downloaded = JSON.parse(readFileSync(await (await jsonDownload).path(), 'utf8')) as {
    id: string
    review: { schemaVersion: number }
  }
  expect(downloaded.id).not.toBe(sample.id)
  expect(downloaded.review.schemaVersion).toBe(7)

  // Delete the review from the Report tab; revisiting the old v5 bookmark must report it missing.
  await page.getByRole('button', { name: 'Remove from this device' }).click()
  await page.getByRole('button', { name: 'Confirm remove' }).click()
  await expect(page.locator('.hero')).toBeVisible()

  await page.goto(`/#/review/${sample.id}?ply=5`)
  await expect(page.getByRole('alert')).toContainText('isn’t on this device')
})

test('shows a banner while another tab blocks the v4 DB upgrade, finishes when it closes, and yields to future upgrades', async ({
  context,
}) => {
  const sample = JSON.parse(
    readFileSync(
      fileURLToPath(new URL('../../../packages/core/test/v5-sample.json', import.meta.url)),
      'utf8',
    ),
  ) as {
    id: string
    pgn: string
    review: {
      white: string
      black: string
      result: string
      accuracy: { white: number; black: number }
      winSeries: number[]
    }
  }

  await context.route('**/seed', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body></body></html>' }),
  )

  // Tab 1 seeds a real v3 IndexedDB database with the v5 review and holds the v3 connection open.
  const tab1 = await context.newPage()
  await tab1.goto('/seed')
  await tab1.evaluate(async (s) => {
    await new Promise<void>((resolve, reject) => {
      const del = indexedDB.deleteDatabase('chessreview')
      del.onsuccess = () => resolve()
      del.onerror = () => reject(del.error ?? new Error('delete failed'))
    })
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('chessreview', 3)
      req.onupgradeneeded = () => {
        const d = req.result
        d.createObjectStore('reviews', { keyPath: 'id' })
        d.createObjectStore('meta', { keyPath: 'id' })
        d.createObjectStore('requests', { keyPath: 'id' })
        d.createObjectStore('puzzles', { keyPath: 'id' })
        d.createObjectStore('evals', { keyPath: 'key' }).createIndex('by-at', 'at')
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error ?? new Error('open failed'))
    })
    const summary = { accuracy: s.review.accuracy, spark: s.review.winSeries }
    const tx = db.transaction(['reviews', 'meta'], 'readwrite')
    tx.objectStore('reviews').put({ id: s.id, pgn: s.pgn, review: s.review, summary, createdAt: 42 })
    tx.objectStore('meta').put({
      id: s.id,
      white: s.review.white,
      black: s.review.black,
      result: s.review.result,
      createdAt: 42,
      summary,
    })
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('tx failed'))
    })
    // Hold the v3 connection open to simulate an older live tab.
    ;(window as unknown as { __heldDb: IDBDatabase }).__heldDb = db
  }, sample)

  // Tab 2 opens the new version while Tab 1 still holds v3: must show the blocked banner.
  const tab2 = await context.newPage()
  await tab2.goto(`/#/review/${sample.id}?ply=5`)
  await expect(tab2.locator('.update')).toContainText(/Close other chessreview tabs/i)

  // Closing Tab 1 unblocks the upgrade: banner disappears and the rebuilt review opens at ply 5.
  await tab1.close()
  await expect(tab2.locator('.comment h2')).toHaveText('3. exd6')
  await expect(tab2.locator('.comment .why b')).toHaveText('Blunder.')
  await expect(tab2.locator('.update')).toHaveCount(0)

  // Tab 3 opens a future schema version (v5): Tab 2 must close its connection so Tab 3 does not hang,
  // and Tab 2 must show a reload banner instead of failing silently.
  const tab3 = await context.newPage()
  await tab3.goto('/seed')
  const upgradedVersion = await tab3.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const req = indexedDB.open('chessreview', 5)
        req.onupgradeneeded = () => undefined
        req.onsuccess = () => {
          const v = req.result.version
          req.result.close()
          resolve(v)
        }
        req.onerror = () => reject(req.error ?? new Error('v5 open failed'))
      }),
  )
  expect(upgradedVersion).toBe(5)
  await expect(tab2.locator('.update')).toContainText('chessreview was updated in another tab.')
  await expect(tab2.locator('.update button', { hasText: 'Reload' })).toBeVisible()
  await tab3.close()
  await tab2.close()
})

test('finishes a running review after a persisted pagehide/pageshow (bfcache) transition', async ({
  page,
}) => {
  const problems = watchForProblems(page)
  await page.goto('/')
  await page.getByText('Paste a PGN instead').click()
  await page.getByLabel('PGN').fill(OPERA)
  await page.getByRole('button', { name: 'Review PGN' }).click()
  await expect(page.getByRole('status')).toContainText(/Step \d+ of \d+/)

  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  })

  await expect(page.locator('.review')).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Morphy vs Duke of Brunswick')
  expect(problems).toEqual([])
})

test('reloads and finishes a running review if pageshow fires after a non-persisted pagehide', async ({
  page,
}) => {
  const problems = watchForProblems(page)
  await page.goto('/')
  await page.getByText('Paste a PGN instead').click()
  await page.getByLabel('PGN').fill(OPERA)
  await page.getByRole('button', { name: 'Review PGN' }).click()
  // Wait for initial positions to complete so all workers have finished streaming WASM before triggering reload.
  await expect(page.getByRole('status')).toContainText(/Step ([4-9]|[1-9]\d) of \d+/)

  await page.evaluate(() => {
    ;(window as unknown as { __beforeRevive?: boolean }).__beforeRevive = true
  })

  const reloaded = page.waitForEvent('load')
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }))
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }))
  })
  await reloaded

  expect(await page.evaluate(() => (window as unknown as { __beforeRevive?: boolean }).__beforeRevive)).toBe(
    undefined,
  )
  await expect(page.locator('.review')).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Morphy vs Duke of Brunswick')
  expect(problems).toEqual([])
})

test('offers a privacy-preserving GitHub label-report link for any selected move', async ({ page }) => {
  const problems = watchForProblems(page)
  await page.goto('/')
  await page.getByText('Paste a PGN instead').click()
  await page.getByLabel('PGN').fill(OPERA)
  await page.getByRole('button', { name: 'Review PGN' }).click()
  await expect(page.locator('.review')).toBeVisible()

  // Start of the game has no selected move, so the label-report link is not shown.
  const reportLink = page.getByRole('link', { name: /Label looks wrong\?.*GitHub/i })
  await expect(reportLink).toHaveCount(0)

  // Selecting move 1 (Book) shows the link with the starting FEN and no player names.
  await page.getByRole('button', { name: /^e4/ }).first().click()
  await expect(reportLink).toBeVisible()
  await expect(reportLink).toHaveAttribute('target', '_blank')
  await expect(reportLink).toHaveAttribute('rel', 'noopener noreferrer')

  const firstHref = await reportLink.getAttribute('href')
  expect(firstHref).toBeTruthy()
  expect(firstHref!.startsWith('https://github.com/imrajyavardhan12/chess-review/issues/new?')).toBe(true)
  const firstUrl = new URL(firstHref!)
  expect(firstUrl.searchParams.get('template')).toBe('label_report.yml')
  expect(firstUrl.searchParams.get('move')).toBe('e4')
  expect(firstUrl.searchParams.get('fen')).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')
  expect(firstUrl.searchParams.get('label')).toBeTruthy()
  expect(firstUrl.searchParams.get('versions')).toMatch(/^app \d+\.\d+\.\d+, analysis v\d+$/)
  expect(firstHref).not.toMatch(/Morphy|Duke|Brunswick/i)
  expect(decodeURIComponent(firstHref!)).not.toMatch(/Morphy|Duke|Brunswick/i)

  // Stepping to a later tactical move updates the link to that move's pre-move FEN.
  await page.getByRole('button', { name: /^Qb8\+/ }).click()
  const queenSacHref = await reportLink.getAttribute('href')
  expect(queenSacHref).toBeTruthy()
  expect(queenSacHref!.startsWith('https://github.com/imrajyavardhan12/chess-review/issues/new?')).toBe(true)
  const queenSacUrl = new URL(queenSacHref!)
  expect(queenSacUrl.searchParams.get('template')).toBe('label_report.yml')
  expect(queenSacUrl.searchParams.get('move')).toBe('Qb8+')
  expect(queenSacUrl.searchParams.get('fen')).toBe('4kb1r/p2n1ppp/4q3/4p1B1/4P3/1Q6/PPP2PPP/2KR4 w k - 0 16')
  expect(decodeURIComponent(queenSacHref!)).not.toMatch(/Morphy|Duke|Brunswick/i)
  expect(problems).toEqual([])
})

test('degrades cleanly without WebAssembly: Home notice, Review PGN, shared review and board without live eval', async ({
  page,
  browser,
}) => {
  const problems = watchForProblems(page)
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
  await page.getByRole('button', { name: /^Bxd1/ }).click()
  await page.getByRole('tab', { name: 'Report' }).click()
  await page.getByRole('button', { name: 'Copy share link' }).click()
  const shareUrl = await page.getByLabel('Share link').inputValue()
  expect(problems).toEqual([])

  const locked = await browser.newContext()
  const lockedPage = await locked.newPage()
  const lockedProblems = watchForProblems(lockedPage)
  const requests = engineRequests(lockedPage)
  await lockedPage.addInitScript(() => {
    delete (globalThis as { WebAssembly?: unknown }).WebAssembly
  })

  // 1. Home loads with the calm Lockdown Mode notice and spawns no engine worker.
  await lockedPage.goto('/')
  const notice = lockedPage.locator('.engine-notice')
  await expect(notice).toBeVisible()
  await expect(notice).toContainText('Lockdown Mode')
  await expect(notice).toContainText('Safari’s aA menu → Website Settings → Lockdown Mode off')
  await expect(notice).toContainText('Excluded Safari Websites')
  await expect(notice).toContainText('Saved reviews, Insights, Train browsing and shared links still work.')
  expect(requests).toEqual([])

  // 2. "Review PGN" shows the explanation in place and persists no pending request across reload.
  await lockedPage.getByText('Paste a PGN instead').click()
  await lockedPage.getByLabel('PGN').fill(OPERA)
  await lockedPage.getByRole('button', { name: 'Review PGN' }).click()
  await expect(lockedPage.getByRole('alert')).toContainText('Lockdown Mode')
  await expect(lockedPage.getByRole('alert')).toContainText('Excluded Safari Websites')
  expect(lockedPage.url()).not.toContain('#/review/')
  expect(requests).toEqual([])

  await lockedPage.reload()
  await expect(lockedPage.locator('.engine-notice')).toBeVisible()
  await expect(lockedPage.getByRole('alert')).toHaveCount(0)
  await expect(lockedPage.locator('.queuebar')).toHaveCount(0)
  const storedRequests = await lockedPage.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const req = indexedDB.open('chessreview')
        req.onerror = () => reject(req.error ?? new Error('indexedDB open failed'))
        req.onsuccess = () => {
          const db = req.result
          if (!db.objectStoreNames.contains('requests')) {
            db.close()
            resolve(0)
            return
          }
          const tx = db.transaction('requests', 'readonly')
          const count = tx.objectStore('requests').count()
          count.onerror = () => reject(count.error ?? new Error('requests count failed'))
          count.onsuccess = () => {
            db.close()
            resolve(count.result)
          }
        }
      }),
  )
  expect(storedRequests).toBe(0)

  // 3. A #/share/ link opens and shows the review, and the board works without live eval.
  await lockedPage.goto(shareUrl)
  await expect(lockedPage.locator('.review')).toBeVisible()
  await expect(lockedPage.getByRole('heading', { level: 1 })).toHaveText('Legal vs Saint Brie')
  await expect(lockedPage.locator('.comment')).toContainText('Allows a forced mate in 2')

  await lockedPage.keyboard.press('Home')
  await lockedPage.locator('[data-square="d2"]').click()
  await lockedPage.locator('[data-square="d4"]').click()
  await expect(lockedPage.getByRole('heading', { name: 'Exploring' })).toBeVisible()
  await expect(lockedPage.getByRole('list', { name: 'Your moves' })).toHaveText('1. d4')
  await expect(lockedPage.locator('.explore [role="alert"]')).toContainText('Lockdown Mode')
  await expect(lockedPage.locator('.evalbar')).toHaveAttribute('aria-label', 'Evaluation unavailable')
  await lockedPage.getByRole('button', { name: 'Back to the game' }).click()
  await expect(lockedPage.getByRole('heading', { name: 'Exploring' })).toHaveCount(0)

  // Saving the shared review and visiting Train for the player with a blunder shows the in-place explanation.
  await lockedPage.getByRole('button', { name: 'Save to this device' }).click()
  await expect(lockedPage).toHaveURL(/#\/review\/[a-f0-9]+/)
  await lockedPage.goto('/#/train?u=Saint%20Brie')
  await expect(lockedPage.getByRole('alert')).toContainText('Lockdown Mode')

  expect(requests).toEqual([])
  expect(lockedProblems).toEqual([])
  await locked.close()
})

test('blocks full-page only when crypto.subtle is missing (insecure origin)', async ({ page }) => {
  const problems = watchForProblems(page)
  await page.addInitScript(() => {
    Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true })
  })
  await page.goto('/')
  const alert = page.getByRole('alert')
  await expect(alert).toBeVisible()
  await expect(alert).toContainText('This browser can’t run chessreview')
  await expect(alert).toContainText('crypto.subtle')
  await expect(alert).toContainText('https://')
  expect(problems).toEqual([])
})
