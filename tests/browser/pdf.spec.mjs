import { test, expect } from '@playwright/test'

test.beforeEach(async ({ page }, testInfo) => {
  const logs = []
  testInfo.diagLogs = logs
  page.on('console', (m) => { if (m.text().startsWith('[diag]')) logs.push(m.text()) })
  await page.addInitScript(() => {
    new MutationObserver((records) => {
      for (const r of records) {
        if (r.target instanceof Element && r.target.classList.contains('textLayer') && r.removedNodes.length)
          console.log('[diag] textLayer cleared', r.removedNodes.length, performance.now().toFixed(1))
        for (const n of r.removedNodes) if (n instanceof Element && n.querySelector?.('.textLayer'))
          console.log('[diag] page subtree removed', performance.now().toFixed(1))
      }
    }).observe(document, { childList: true, subtree: true })
    document.addEventListener('mousedown', () => console.log('[diag] mousedown', performance.now().toFixed(1)), true)
    document.addEventListener('mouseup', () => console.log('[diag] mouseup sel=' + JSON.stringify(String(getSelection())).slice(0, 40), performance.now().toFixed(1)), true)
    document.addEventListener('dblclick', () => console.log('[diag] dblclick sel=' + JSON.stringify(String(getSelection())).slice(0, 40), performance.now().toFixed(1)), true)
  })
})
test.afterEach(async ({}, testInfo) => {
  const failed = testInfo.status !== testInfo.expectedStatus
  if (failed || testInfo.repeatEachIndex === 0)
    console.log(`==== DIAG ${failed ? 'FAILED' : 'passed'} ${testInfo.title} #${testInfo.repeatEachIndex} ====\n` + testInfo.diagLogs.join('\n'))
})


test('the shared formatter bundle works in a real module worker', async ({ page }) => {
  await page.goto('/')
  const url = await page.locator('[data-formatter-worker-url]').getAttribute('data-formatter-worker-url')
  const result = await page.evaluate((url) => new Promise((resolve, reject) => {
    const worker = new Worker(url, { type: 'module' })
    const timeout = setTimeout(() => { worker.terminate(); reject(new Error('Formatter timed out')) }, 10000)
    worker.onmessage = ({ data }) => { clearTimeout(timeout); worker.terminate(); resolve(data) }
    worker.onerror = () => { clearTimeout(timeout); worker.terminate(); reject(new Error('Formatter worker failed')) }
    worker.postMessage({ type: 'format', requestId: 1, code: 'Hello world.', options: {} })
  }), url)
  expect(result).toEqual({ type: 'format-result', requestId: 1, formatted: 'Hello world.' })
})

test('PDF loading errors remain local and a subsequent compilation recovers', async ({ page }) => {
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/?invalid-pdf')
  await expect(page.locator('.preview-error')).toBeVisible()
  await expect(page.locator('.monaco-editor')).toBeVisible()
  await page.getByRole('button', { name: 'Recompile', exact: true }).click()
  await expect(page.locator('.textLayer span').filter({ hasText: 'The revised method works.' })).toBeVisible()
  await expect(page.locator('.preview-error')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('a failed replacement PDF preserves the displayed generation', async ({ page }) => {
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/?invalid-next-pdf')
  const text = page.locator('.textLayer span').filter({ hasText: 'The efficient method works.' })
  await expect(text).toBeVisible()
  const failure = page.waitForEvent('console', { predicate: (message) => message.text().includes('PDF load error:') })
  await page.getByRole('button', { name: 'Recompile', exact: true }).click()
  await failure
  await expect(text).toBeVisible()
  await expect(page.locator('[data-pdf-generation="1"]')).toHaveAttribute('aria-hidden', 'false')
  await expect(page.locator('.preview-error')).toHaveCount(0)
  await page.getByRole('button', { name: 'Recompile', exact: true }).click()
  await expect(page.locator('[data-pdf-generation="3"]')).toHaveAttribute('aria-hidden', 'false')
  await expect(page.locator('.textLayer span').filter({ hasText: 'The revised method works.' })).toBeVisible()
  expect(errors).toEqual([])
})

async function selectFixtureText(page, backwards = false) {
  // Use the drawn glyph coordinates so a misaligned text layer cannot pass.
  const canvas = await page.locator('.react-pdf__Page__canvas').boundingBox()
  const scale = canvas.width / 600
  const y = canvas.y + 54 * scale
  const left = canvas.x + 61 * scale
  const right = canvas.x + 270 * scale
  await page.mouse.move(backwards ? right : left, y)
  await page.mouse.down()
  await page.mouse.move(backwards ? left : right, y, { steps: 20 })
  await page.mouse.up()
}

test('real PDF worker renders canvas, text and annotations across zoom and generations', async ({
  page
}) => {
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  const text = page.locator('.textLayer span').filter({ hasText: 'The efficient method works.' })
  await expect(text).toBeVisible()
  await expect(page.locator('.annotationLayer a')).toHaveAttribute('href', 'https://example.org/')
  const buffer = page.locator('.preview-page-buffer')
  await expect.poll(() => buffer.evaluate((canvas) => canvas.width)).toBeGreaterThan(0)
  await page.evaluate(() => {
    window.blankPdfFrames = 0
    window.monitorPdf = true
    const sample = () => {
      const page = document.querySelector('[data-pdf-generation="1"] .react-pdf__Page')
      if (page) {
        const visible = [...page.querySelectorAll('canvas')].some((canvas) => {
          const style = getComputedStyle(canvas)
          return (
            canvas.width > 0 &&
            canvas.height > 0 &&
            style.display !== 'none' &&
            style.visibility !== 'hidden'
          )
        })
        if (!visible) window.blankPdfFrames++
      }
      if (window.monitorPdf) requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  })
  for (const action of ['Zoom in', 'Zoom out', 'Zoom in']) {
    await page.getByRole('button', { name: action, exact: true }).click()
    await expect(text).toBeVisible()
    await expect
      .poll(() =>
        buffer.evaluate((canvas) => {
          const pixels = canvas
            .getContext('2d')
            .getImageData(0, 0, canvas.width, canvas.height).data
          return pixels.some(
            (value, index) => index % 4 === 0 && value < 100 && pixels[index + 3] > 0
          )
        })
      )
      .toBe(true)
    await expect
      .poll(() => buffer.evaluate((canvas) => canvas.width * canvas.height))
      .toBeLessThanOrEqual(2_000_000)
  }
  expect(
    await page.evaluate(() => {
      window.monitorPdf = false
      return window.blankPdfFrames
    })
  ).toBe(0)
  await page.getByRole('button', { name: 'Recompile' }).click()
  await expect(page.locator('[data-pdf-generation="2"] .textLayer')).toContainText(
    'The revised method works.'
  )
  await expect(page.locator('[data-pdf-generation="1"]')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('PDF drag selection highlights real Monaco and carries into Markdown', async ({ page }) => {
  await page.goto('/')
  const text = page.locator('.textLayer span').filter({ hasText: 'The efficient method works.' })
  await expect(text).toBeVisible()
  const bounds = await text.boundingBox()
  await page.mouse.move(bounds.x + 1, bounds.y + bounds.height / 2)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width - 1, bounds.y + bounds.height / 2, { steps: 20 })
  await page.mouse.up()
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toContain('efficient method')
  await expect(page.getByTestId('source-highlight')).toContainText('efficient method')
  await expect(page.locator('.monaco-editor .editor-preview-selection')).toBeVisible()
  await page.getByRole('button', { name: 'Toggle Markdown' }).click()
  const markdown = page.getByRole('textbox', { name: 'Markdown source' })
  await expect(markdown).toBeVisible()
  await expect
    .poll(() =>
      markdown.evaluate((area) => area.value.slice(area.selectionStart, area.selectionEnd))
    )
    .toContain('efficient method')
})

test('Ctrl+click on PDF moves the real Monaco editor to the source line', async ({ page }) => {
  await page.goto('/')
  const text = page.locator('.textLayer span').filter({ hasText: 'The efficient method works.' })
  await expect(text).toBeVisible()
  await text.click({ modifiers: ['Control'] })
  await expect(page.locator('.monaco-editor .editor-flash-line')).toBeVisible()
  await expect(page.getByTestId('source-editor')).toHaveAttribute('data-cursor-line', '2')
  await expect.poll(() => page.locator('.monaco-editor').evaluate((editor) => editor.contains(document.activeElement))).toBe(true)
})

test('PDF text remains selectable after a panel resize loses window focus', async ({ page }) => {
  await page.goto('/')
  const text = page.locator('.textLayer span').filter({ hasText: 'The efficient method works.' })
  await expect(text).toBeVisible()
  const resize = await page.getByRole('button', { name: 'Resize panel', exact: true }).boundingBox()
  await page.mouse.move(resize.x + resize.width / 2, resize.y + resize.height / 2)
  await page.mouse.down()
  // A release in another window is not delivered to the app.
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await expect(page.locator('body')).not.toHaveCSS('user-select', 'none')
  await page.mouse.up()

  await selectFixtureText(page)
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toContain('efficient method')
  await expect(page.getByTestId('source-highlight')).toContainText('efficient method')
})

test.describe('PDF selection inside desktop chrome', () => {
  test.use({ deviceScaleFactor: 2 })

  test('selects drawn text in both directions even when the surrounding UI disables selection', async ({ page }) => {
    await page.goto('/')
    await expect(page.locator('.textLayer span').first()).toBeVisible()
    await page.addStyleTag({ content: 'body { -webkit-user-select: none; user-select: none; }' })
    for (const backwards of [false, true]) {
      // Start from the editor, as when switching from writing to reading the PDF.
      await page.locator('.monaco-editor textarea').focus()
      await page.evaluate(() => window.getSelection()?.removeAllRanges())
      await selectFixtureText(page, backwards)
      await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toContain('efficient method')
      await expect(page.getByTestId('source-highlight')).toContainText('efficient method')
    }
  })
})

test('citation links open details in place using real PDF annotation destinations', async ({ page }) => {
  await page.goto('/?citations')
  const links = page.locator('[data-page-number="1"] .annotationLayer a')
  await expect(links).toHaveCount(4)
  // React-PDF hides every named destination behind the same href.
  await expect(links.first()).toHaveAttribute('href', '#')
  const viewer = page.locator('.preview-container')
  const scrollTop = await viewer.evaluate(el => el.scrollTop)
  await links.first().click()
  const popup = page.getByRole('dialog', { name: 'Citation details' })
  await expect(popup).toContainText('An efficient method')
  await expect(popup).toContainText('Kim and Park')
  await expect(popup).toContainText('2026 · Methods Journal')
  await expect.poll(() => viewer.evaluate(el => el.scrollTop)).toBe(scrollTop)
  await page.mouse.move(5, 5)
  await expect(popup).toBeVisible()
  await popup.getByRole('button', { name: 'Check original source' }).click()
  expect(await page.evaluate(() => sessionStorage.getItem('opened-url'))).toBe('https://doi.org/10.1000%2Fmethod')
  await page.keyboard.press('Escape')
  await expect(popup).toHaveCount(0)
  await expect(links.first()).toBeFocused()
  await links.nth(1).focus()
  await page.keyboard.press('Enter')
  await expect(popup).toContainText('A useful reference')
  await expect.poll(() => viewer.evaluate(el => el.scrollTop)).toBe(scrollTop)
  await popup.getByRole('button', { name: 'Close citation details' }).click()
  await expect(popup).toHaveCount(0)
  await links.nth(3).click()
  await expect(popup).toContainText('No bibliography details found')
  await expect.poll(() => viewer.evaluate(el => el.scrollTop)).toBe(scrollTop)
  await page.keyboard.press('Escape')
  await links.nth(2).click()
  await expect.poll(() => viewer.evaluate(el => el.scrollTop)).toBeGreaterThan(scrollTop + 300)
  await expect(popup).toHaveCount(0)
})

test('citation groups preview together and close on outside click, scroll and recompile', async ({ page }) => {
  await page.goto('/?citations')
  const group = page.locator('.textLayer span').filter({ hasText: '[1,2]' })
  const popup = page.getByRole('dialog', { name: 'Citation details' })
  await group.click()
  await expect(popup).toContainText('An efficient method')
  await expect(popup).toContainText('A useful reference')
  await page.mouse.click(10, 10)
  await expect(popup).toHaveCount(0)
  await group.click()
  await expect(popup).toBeVisible()
  await page.locator('.preview-container').evaluate(el => { el.scrollTop += 40 })
  await expect(popup).toHaveCount(0)
  await group.click()
  await expect(popup).toBeVisible()
  await page.getByRole('button', { name: 'Recompile', exact: true }).click()
  await expect(page.locator('[data-pdf-generation="2"] .textLayer').first()).toBeVisible()
  await expect(popup).toHaveCount(0)
})

test('citation popup adds Zotero library details without moving the PDF', async ({ page }) => {
  await page.goto('/?citations&zotero')
  const link = page.locator('[data-page-number="1"] .annotationLayer a').first()
  await expect(link).toBeVisible()
  const viewer = page.locator('.preview-container')
  const before = await viewer.evaluate((element) => element.scrollTop)
  await link.click()
  const popup = page.getByRole('dialog', { name: 'Citation details' })
  await expect(popup).toContainText('An efficient method in Zotero')
  await expect(popup).toContainText('An abstract from the Zotero library.')
  await expect.poll(() => viewer.evaluate((element) => element.scrollTop)).toBe(before)
  await popup.getByRole('button', { name: 'Open in Zotero' }).click()
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('opened-zotero'))).toBe('ABCD2345')
  await expect(popup).toBeVisible()
  await page.getByRole('button', { name: 'Recompile', exact: true }).click()
  await expect(page.locator('[data-pdf-generation="2"] .textLayer').first()).toBeVisible()
  await expect(popup).toHaveCount(0)
})

test('PDF search stays in the viewer and follows the displayed generation', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.textLayer span').first()).toBeVisible()
  await page.getByRole('button', { name: 'Find in PDF', exact: true }).click()
  const input = page.getByRole('textbox', { name: 'Find in PDF', exact: true })
  await expect(input).toBeFocused()
  await input.fill('efficient')
  await expect(page.locator('.pdf-search-highlight')).toBeVisible()
  await expect(page.getByRole('search')).toContainText('1 / 1')
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
  await expect(page.locator('.pdf-search-highlight')).toBeVisible()
  await page.getByRole('button', { name: 'Recompile' }).click()
  await expect(page.locator('[data-pdf-generation="2"] .textLayer')).toContainText('revised')
  await expect(page.getByRole('search')).toContainText('0 / 0')
  await input.fill('revised')
  await expect(page.locator('[data-pdf-generation="2"] .pdf-search-current')).toBeVisible()
  await input.press('Escape')
  await expect(input).toHaveCount(0)
  await expect(page.locator('.pdf-search-highlight')).toHaveCount(0)
})

test('document find opens the active TeX or Markdown search surface', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.monaco-editor')).toBeVisible()
  await page.getByRole('button', { name: 'Find document', exact: true }).click()
  await expect(page.locator('.monaco-editor .find-widget')).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Find', exact: true })).toBeFocused()
  await page.getByRole('textbox', { name: 'Find', exact: true }).fill('efficient')
  await expect(page.locator('.monaco-editor .find-widget')).toContainText('1 of 1')
  await page.getByRole('button', { name: 'Toggle Markdown' }).click()
  await page.getByRole('button', { name: 'Find document', exact: true }).click()
  const input = page.getByRole('textbox', { name: 'Find in document', exact: true })
  await expect(input).toBeFocused()
  await input.fill('method')
  const area = page.getByRole('textbox', { name: 'Markdown source' })
  await expect.poll(() => area.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe('method')
  await input.press('Escape')
  await expect(area).toBeFocused()
  await expect(input).toHaveCount(0)
})

for (const mode of ['continuous', 'single']) {
  test(`PDF search reaches unrendered pages in ${mode} mode and counts repeated occurrences`, async ({ page }) => {
    await page.goto('/?multipage')
    await expect(page.locator('[data-page-number="1"] .textLayer')).toBeVisible()
    if (mode === 'single') await page.getByRole('button', { name: 'Single page' }).click()
    await expect(page.locator('[data-page-number="24"]')).toHaveCount(0)
    await page.getByRole('button', { name: 'Find in PDF', exact: true }).click()
    const input = page.getByRole('textbox', { name: 'Find in PDF', exact: true })
    await input.fill('distant target')
    await expect(page.getByRole('search')).toContainText('1 / 3')
    const current = page.locator('.pdf-search-current')
    await expect(page.locator('[data-page-number="12"] .pdf-search-current')).toBeVisible()
    const firstX = await current.evaluate((element) => element.getBoundingClientRect().x)
    await input.press('Enter')
    await expect(page.getByRole('search')).toContainText('2 / 3')
    await expect.poll(async () => (await current.boundingBox())?.x).toBeGreaterThan(firstX)
    await input.press('Enter')
    await expect(page.getByRole('search')).toContainText('3 / 3')
    await expect(page.locator('[data-page-number="24"] .pdf-search-current')).toBeVisible()
    await input.press('Enter')
    await expect(page.getByRole('search')).toContainText('1 / 3')
    await expect(page.locator('[data-page-number="12"] .pdf-search-current')).toBeVisible()
    await input.press('Escape')
    await expect(page.locator('.pdf-search-highlight')).toHaveCount(0)
  })
}

test('PDF evidence reads actual page text, persists excerpts and detects replaced bytes', async ({ page }) => {
  await page.goto('/?evidence')
  await page.getByRole('button', { name: 'Link PDF evidence' }).click()
  await page.getByRole('combobox', { name: 'Reference PDF', exact: true }).selectOption('reference.pdf')
  await page.getByRole('button', { name: 'Read page', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Page text · select an excerpt', exact: true })).toHaveValue('The efficient method works.')
  await page.getByRole('textbox', { name: 'Excerpt', exact: true }).fill('A fabricated finding')
  await expect(page.getByRole('button', { name: 'Save excerpt' })).toBeDisabled()
  await page.getByRole('textbox', { name: 'Excerpt', exact: true }).fill('efficient method')
  await page.getByRole('button', { name: 'Save excerpt' }).click()
  await expect(page.locator('.citation-evidence-record')).toContainText('efficient method')
  await expect(page.locator('.citation-evidence-record')).toContainText('matched the page text')
  await page.reload()
  await page.getByRole('button', { name: 'Link PDF evidence' }).click()
  await expect(page.locator('.citation-evidence-record')).toContainText('Saved excerpt · not rechecked')
  await page.getByRole('button', { name: 'Replace reference PDF' }).click()
  await page.getByRole('button', { name: 'Open page and recheck' }).click()
  await expect(page.locator('.citation-evidence-record')).toContainText('The PDF has changed since saving.')
  await expect(page.getByRole('textbox', { name: 'Page text · select an excerpt', exact: true })).toHaveValue('The revised method works.')
  await page.getByRole('button', { name: 'Remove excerpt' }).click()
  await expect(page.locator('.citation-evidence-record')).toHaveCount(0)
})
