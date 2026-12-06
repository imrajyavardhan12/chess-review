import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

const game = (white: string, black: string, moves: string, result: string, tc = '600', date?: string) =>
  `[White "${white}"]\n[Black "${black}"]\n[Result "${result}"]\n${date === undefined ? `[Date "2026.09.0${moves.length % 9}"]\n` : date ? `[Date "${date}"]\n` : ''}[TimeControl "${tc}"]\n\n${moves} ${result}`

const LEGAL = game(
  'Morphy',
  'Saint Brie',
  '1. e4 e5 2. Nf3 d6 3. Bc4 Bg4 4. Nc3 g6 5. Nxe5 Bxd1 6. Bxf7+ Ke7 7. Nd5#',
  '1-0',
)
const MATE = game('Anderssen', 'Morphy', '1. f3 e5 2. g4 Qh4#', '0-1')
const LEGAL_OLD_RAPID = game(
  'Morphy',
  'Saint Brie',
  '1. e4 e5 2. Nf3 d6 3. Bc4 Bg4 4. Nc3 g6 5. Nxe5 Bxd1 6. Bxf7+ Ke7 7. Nd5#',
  '1-0',
  '600',
  '2020.01.01',
)
const MATE_RECENT_BLITZ = game('Anderssen', 'Morphy', '1. f3 e5 2. g4 Qh4#', '0-1', '180', '')

test('says what insights are for before any game is reviewed', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('link', { name: 'Insights' }).click()
  await expect(page.getByRole('heading', { name: 'Insights', level: 1 })).toBeVisible()
  await expect(page.getByText('No reviewed games on this device yet.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Review a game' })).toHaveAttribute('href', '#/')
})

test('sums up a player’s reviewed games, from this device only', async ({ page }) => {
  const problems: string[] = []
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()))
  for (const pgn of [LEGAL, MATE]) {
    await page.goto('/')
    await page.getByText('Paste a PGN instead').click()
    await page.getByLabel('PGN').fill(pgn)
    await page.getByRole('button', { name: 'Review PGN' }).click()
    await expect(page.locator('.review')).toBeVisible()
  }
  await page.goto('/#/insights')
  await expect(page.getByLabel('Player')).toHaveValue('Morphy') // the player in both games
  await expect(page.getByText('2 games reviewed.')).toBeVisible()
  await expect(page.getByRole('img', { name: /^Accuracy in 2 games/ })).toBeVisible()
  const times = page.getByRole('table').last()
  await expect(times).toContainText('Rapid')
  await expect(times).toContainText('2 / 0 / 0') // won both
  // Switching player re-reads the games from that side.
  await page.getByLabel('Player').selectOption('Saint Brie')
  await expect(page.getByText('1 game reviewed.')).toBeVisible()
  await expect(page.getByRole('table').last()).toContainText('0 / 0 / 1')
  expect(problems).toEqual([])
})

test('links a recurring tactic to the puzzles that practise it', async ({ page }) => {
  await page.goto('/')
  await page.getByText('Paste a PGN instead').click()
  await page.getByLabel('PGN').fill(MATE)
  await page.getByRole('button', { name: 'Review PGN' }).click()
  await expect(page.locator('.review')).toBeVisible()
  await page.goto('/#/insights')
  await page.getByLabel('Player').selectOption('Anderssen')
  const link = page.getByRole('link', { name: /^Practise/ }).first()
  await expect(link).toHaveAttribute('href', /^#\/train\?tactic=\w+&p=(allowed|missed)&u=Anderssen$/)
})

test('filters insights by colour, speed, and date range, and drills into opening mistakes', async ({
  page,
}) => {
  for (const pgn of [LEGAL_OLD_RAPID, MATE_RECENT_BLITZ]) {
    await page.goto('/')
    await page.getByText('Paste a PGN instead').click()
    await page.getByLabel('PGN').fill(pgn)
    await page.getByRole('button', { name: 'Review PGN' }).click()
    await expect(page.locator('.review')).toBeVisible()
  }

  await page.goto('/#/insights')
  await expect(page.getByText('2 games reviewed.')).toBeVisible()

  // Colour filter chips
  const colourGroup = page.getByRole('group', { name: 'Colour' })
  await colourGroup.getByRole('button', { name: /As White/ }).click()
  await expect(page.getByText('1 game reviewed.')).toBeVisible()
  await colourGroup.getByRole('button', { name: /As Black/ }).click()
  await expect(page.getByText('1 game reviewed.')).toBeVisible()
  await colourGroup.getByRole('button', { name: /^All/ }).click()
  await expect(page.getByText('2 games reviewed.')).toBeVisible()

  // Time control filter chips (rendered when >1 time control exists)
  const speedGroup = page.getByRole('group', { name: 'Time control' })
  await speedGroup.getByRole('button', { name: 'Blitz' }).click()
  await expect(page.getByText('1 game reviewed.')).toBeVisible()
  await expect(page.getByRole('table').last()).toContainText('Blitz')
  await speedGroup.getByRole('button', { name: 'All speeds' }).click()
  await expect(page.getByText('2 games reviewed.')).toBeVisible()

  // Date range + empty slice + reset
  const rangeGroup = page.getByRole('group', { name: 'Date range' })
  await rangeGroup.getByRole('button', { name: 'Last 30 days' }).click()
  await expect(page.getByText('1 game reviewed.')).toBeVisible()
  await colourGroup.getByRole('button', { name: /As White/ }).click()
  await expect(page.getByText('No games match these filters.')).toBeVisible()
  await page.getByRole('button', { name: 'Reset filters' }).click()
  await expect(page.getByText('2 games reviewed.')).toBeVisible()

  // Opening repertoire White/Black segmented switcher
  const repGroup = page.getByRole('radiogroup', { name: 'Repertoire colour' })
  await expect(repGroup).toBeVisible()
  await repGroup.getByRole('radio', { name: /^As Black/ }).click()
  await expect(page.locator('.rep tbody tr')).toHaveCount(1)

  // Drill into an opening mistake directly at its ply
  await page.getByLabel('Player').selectOption('Anderssen')
  const drillLink = page.locator('.rep tbody a').first()
  const href = await drillLink.getAttribute('href')
  expect(href).toMatch(/^#\/review\/[a-f0-9]+\?u=Anderssen&ply=\d+$/)
  await drillLink.click()
  await expect(page.locator('.review')).toBeVisible()
  await expect(page.locator('.mcell[aria-current="true"]')).toBeVisible()
})

test('insights page passes WCAG 2.1 A/AA in light and dark themes and fits 390px mobile', async ({
  page,
}) => {
  for (const pgn of [LEGAL_OLD_RAPID, MATE_RECENT_BLITZ]) {
    await page.goto('/')
    await page.getByText('Paste a PGN instead').click()
    await page.getByLabel('PGN').fill(pgn)
    await page.getByRole('button', { name: 'Review PGN' }).click()
    await expect(page.locator('.review')).toBeVisible()
  }

  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => localStorage.setItem('chessreview.prefs', JSON.stringify({ theme: t })), theme)
    await page.goto('/#/insights')
    await page.reload()
    await expect(page.getByText('2 games reviewed.')).toBeVisible()
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(results.violations).toEqual([])
  }

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('.insights-filters')).toBeVisible()
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }))
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth)
})
