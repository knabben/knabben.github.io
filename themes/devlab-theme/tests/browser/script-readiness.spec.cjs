const { test, expect } = require('@playwright/test');

const actions = [
  ['theme.js', '[data-theme-toggle]'],
  ['announcement.js', '[data-announcement-dismiss]'],
  ['search-init.js', '[data-search-input]'],
];

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });
  test('unavailable actions are absent and search has a readable fallback', async ({ page }) => {
    await page.goto('./');
    for (const [, selector] of actions) await expect(page.locator(selector)).toBeHidden();
    await expect(page.locator('[data-search-shortcut]')).toBeHidden();
    await expect(page.locator('[data-search-fallback]')).toHaveText('Search is currently unavailable.');
    await expect(page.locator('[data-search-fallback]')).toBeVisible();
    await expect(page.locator('main')).toBeVisible();
  });
});

for (const [file, selector] of actions) {
  test(`a failed ${file} leaves a fallback instead of an inactive action`, async ({ page }) => {
    await page.route(`**/js/${file}?*`, route => route.abort());
    await page.goto('./');
    await expect(page.locator(selector)).toBeHidden();
    if (file === 'search-init.js') {
      await expect(page.locator('[data-search-fallback]')).toBeVisible();
      await expect(page.locator('[data-search-shortcut]')).toBeHidden();
    }
    for (const [otherFile, otherSelector] of actions) {
      if (otherFile !== file) await expect(page.locator(otherSelector)).toBeVisible();
    }
  });
}

test('late initializers reveal functioning controls without moving the header', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // Keep the native menu in use so this test isolates these controls.
  await page.route('**/js/site-menu.js?*', route => route.abort());
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  await page.route(/\/js\/(theme|announcement|search-init)\.js\?/, async route => {
    await pending;
    await route.continue();
  });
  await page.goto('./', { waitUntil: 'commit' });
  // Deferred scripts delay DOMContentLoaded; inspect the parsed document while
  // their requests remain pending instead of awaiting that event.
  await page.locator('main').waitFor();
  for (const [, selector] of actions) await expect(page.locator(selector)).toBeHidden();
  const before = await page.locator('.site-header').boundingBox();
  release();
  for (const [, selector] of actions) await expect(page.locator(selector)).toBeVisible();
  const after = await page.locator('.site-header').boundingBox();
  expect(after.y).toBe(before.y);
  expect(after.height).toBe(before.height);
  await page.locator('[data-theme-toggle]').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme-mode', 'system');
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.locator('[data-search-input]')).toBeFocused();
  await page.locator('[data-announcement-dismiss]').click();
  await expect(page.locator('[data-announcement]')).toBeHidden();
});

for (const width of [390, 760, 761]) {
  test(`late navigation scripts preserve the initial layout at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.addInitScript(() => {
      const group = new URL('advanced/', location.href).href;
      localStorage.setItem('devlab-docs-nav-state-v1', JSON.stringify({ [group]: true }));
    });
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    await page.route(/\/js\/(site-menu|docs-nav)\.js\?/, async route => {
      await pending;
      await route.continue();
    });

    try {
      await page.goto('docs/', { waitUntil: 'commit' });
      const heading = page.getByRole('heading', { level: 1 });
      const header = page.locator('.site-header');
      const sidebar = page.locator('.docs-sidebar');
      const opener = page.getByRole('button', { name: 'Open menu', exact: true });
      await expect(heading).toBeVisible();
      if (width <= 760) {
        await expect(sidebar).toBeHidden();
        await expect(opener).toBeVisible();
      } else {
        await expect(sidebar).toBeVisible();
        await expect(opener).toBeHidden();
        await expect(sidebar.locator('[data-docs-nav-disclosure]').first()).toHaveJSProperty('open', true);
      }
      const headerBefore = await header.boundingBox();
      const headingBefore = await heading.boundingBox();

      release();
      await page.waitForLoadState();
      expect(await header.boundingBox()).toEqual(headerBefore);
      expect(await heading.boundingBox()).toEqual(headingBefore);
    } finally {
      release();
    }
  });
}
