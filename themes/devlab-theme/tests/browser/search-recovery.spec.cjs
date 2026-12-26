const { test, expect } = require('@playwright/test');

function watchDependencies(page) {
  const counts = { engine: 0, index: 0, ui: 0 };
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/elasticlunr.min.js')) counts.engine++;
    if (path.endsWith('/search_index.en.js')) counts.index++;
    if (path.endsWith('/js/search.js')) counts.ui++;
  });
  return counts;
}

test('loading is visible, stays lazy and catches up with the latest query', async ({ page }) => {
  const requests = watchDependencies(page);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/search_index.en.js*', async route => {
    await gate;
    await route.continue();
  });
  await page.goto('./');
  expect(requests).toEqual({ engine: 0, index: 0, ui: 0 });
  const input = page.getByRole('combobox', { name: 'Search' });
  const popup = page.locator('[data-search-results]');
  await input.fill('quasarspanner');
  await expect(page.locator('[data-search]')).toHaveAttribute('data-search-state', 'loading');
  await expect(popup).toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('[data-search-message]')).toHaveText('Loading search…');
  await expect(page.locator('[data-search-status]')).toHaveText('Loading search…');
  await expect(page.getByRole('button', { name: 'Retry search' })).toBeHidden();
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.press('ControlOrMeta+k');
  await input.fill('batchprobe');
  expect(requests).toEqual({ engine: 1, index: 1, ui: 0 });
  release();
  await expect(page.getByRole('option')).toHaveCount(8);
  await expect(page.locator('[data-search]')).toHaveAttribute('data-search-state', 'ready');
  await expect(popup).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('[data-search-status]')).toHaveText('Showing 8 of 19 results.');
  expect(requests).toEqual({ engine: 1, index: 1, ui: 1 });
});

test('a failed index download retries from the failed source with the keyboard', async ({ page }) => {
  const requests = watchDependencies(page);
  let attempts = 0;
  await page.route('**/search_index.en.js*', async route => {
    if (++attempts === 1) {
      await route.fulfill({ status: 500, body: 'Temporary failure' });
    } else {
      await route.continue();
    }
  });
  await page.goto('./');
  const input = page.getByRole('combobox', { name: 'Search' });
  await input.fill('batchprobe');
  await expect(page.locator('[data-search]')).toHaveAttribute('data-search-state', 'failed');
  await expect(page.locator('[data-search-status]')).toHaveText('Search is currently unavailable.');
  expect(requests).toEqual({ engine: 1, index: 1, ui: 0 });
  await expect(input).toHaveValue('batchprobe');
  await input.press('Tab');
  const retry = page.getByRole('button', { name: 'Retry search' });
  await expect(retry).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('option')).toHaveCount(8);
  await expect(input).toBeFocused();
  await expect(retry).toBeHidden();
  expect(requests).toEqual({ engine: 1, index: 2, ui: 1 });
  await page.getByRole('button', { name: 'Show more results' }).click();
  await expect(page.getByRole('option')).toHaveCount(16);
});

test('retry remains available when the UI bundle itself fails to download', async ({ page }) => {
  const requests = watchDependencies(page);
  let attempts = 0;
  await page.route('**/js/search.js*', async route => {
    if (++attempts === 1) {
      await route.fulfill({ status: 404, body: 'Not found' });
    } else {
      await route.continue();
    }
  });
  await page.goto('./');
  await page.getByRole('combobox', { name: 'Search' }).fill('batchprobe');
  const retry = page.getByRole('button', { name: 'Retry search' });
  await expect(retry).toBeVisible();
  expect(requests).toEqual({ engine: 1, index: 1, ui: 1 });
  await retry.click();
  await expect(page.getByRole('option')).toHaveCount(8);
  expect(requests).toEqual({ engine: 1, index: 1, ui: 2 });
  await page.getByRole('button', { name: 'Show more results' }).click();
  await expect(page.getByRole('option')).toHaveCount(16);
});

test('an unusable downloaded index can recover without installing UI handlers twice', async ({ page }) => {
  const requests = watchDependencies(page);
  let attempts = 0;
  await page.route('**/search_index.en.js*', async route => {
    if (++attempts === 1) {
      await route.fulfill({ status: 200, contentType: 'application/javascript', body: 'window.searchIndex = null;' });
    } else {
      await route.continue();
    }
  });
  await page.goto('./');
  await page.getByRole('combobox', { name: 'Search' }).fill('batchprobe');
  const retry = page.getByRole('button', { name: 'Retry search' });
  await expect(retry).toBeVisible();
  expect(requests).toEqual({ engine: 1, index: 1, ui: 1 });
  await retry.click();
  await expect(page.getByRole('option')).toHaveCount(8);
  // The browser may reuse the engine script from memory without another
  // network event. Recovery must fetch the index and install the UI only once.
  expect(requests).toMatchObject({ index: 2, ui: 1 });
  await page.getByRole('button', { name: 'Show more results' }).click();
  await expect(page.getByRole('option')).toHaveCount(16);
});

test('Escape during loading keeps the popup closed when downloading finishes', async ({ page }) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/search_index.en.js*', async route => {
    await gate;
    await route.continue();
  });
  await page.goto('./');
  const input = page.getByRole('combobox', { name: 'Search' });
  await input.fill('quasarspanner');
  await expect(page.locator('[data-search-results]')).toBeVisible();
  await input.press('Escape');
  await expect(page.locator('[data-search-results]')).toBeHidden();
  await expect(input).toHaveValue('quasarspanner');
  release();
  await expect(page.locator('[data-search]')).toHaveAttribute('data-search-state', 'ready');
  await expect(page.locator('[data-search-results]')).toBeHidden();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByRole('option', { name: /Quasarspanner setup/ })).toBeVisible();
});

for (const closeAction of ['Escape', 'leaving the field']) {
  test(`a late retry error keeps results closed after ${closeAction}`, async ({ page }) => {
    const requests = watchDependencies(page);
    let attempts = 0;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route('**/search_index.en.js*', async route => {
      attempts++;
      if (attempts === 1) {
        await route.fulfill({
          status: 200,
          contentType: 'application/javascript',
          body: 'window.searchIndex = null;',
        });
      } else if (attempts === 2) {
        await gate;
        await route.abort('failed');
      } else {
        await route.continue();
      }
    });

    await page.goto('./');
    const input = page.getByRole('combobox', { name: 'Search' });
    const retry = page.getByRole('button', { name: 'Retry search' });
    const popup = page.locator('[data-search-results]');
    const search = page.locator('[data-search]');
    await input.fill('batchprobe');
    await expect(retry).toBeVisible();
    expect(requests.ui).toBe(1);

    await retry.click();
    await expect.poll(() => attempts).toBe(2);
    await expect(search).toHaveAttribute('data-search-state', 'loading');
    await input.press(closeAction === 'Escape' ? 'Escape' : 'Tab');
    if (closeAction !== 'Escape') await expect(input).not.toBeFocused();
    await expect(popup).toBeHidden();

    release();
    await expect(search).toHaveAttribute('data-search-state', 'failed');
    await expect(popup).toBeHidden();
    await expect(page.locator('[data-search-status]')).toHaveText('');
    await expect(input).toHaveValue('batchprobe');

    // A deliberate return to search reveals the retry action. A late network
    // event by itself must never reopen a popup that the visitor has closed.
    if (closeAction === 'Escape') await input.press('Tab');
    await input.focus();
    await expect(retry).toBeVisible();
    await retry.click();
    await expect(search).toHaveAttribute('data-search-state', 'ready');
    await expect(page.getByRole('option')).toHaveCount(8);
    expect(requests).toMatchObject({ index: 3, ui: 1 });
    await page.getByRole('button', { name: 'Show more results' }).click();
    await expect(page.getByRole('option')).toHaveCount(16);
  });
}

test('the search shortcut reopens a recoverable error while the field stays focused', async ({ page }) => {
  let attempts = 0;
  await page.route('**/search_index.en.js*', async route => {
    if (++attempts === 1) {
      await route.fulfill({ status: 200, contentType: 'application/javascript', body: 'window.searchIndex = null;' });
    } else {
      await route.continue();
    }
  });
  await page.goto('./');
  const input = page.getByRole('combobox', { name: 'Search' });
  const retry = page.getByRole('button', { name: 'Retry search' });
  await input.fill('quasarspanner');
  await expect(retry).toBeVisible();
  await input.press('Escape');
  await expect(input).toBeFocused();
  await expect(page.locator('[data-search-results]')).toBeHidden();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(page.getByRole('option', { name: /Quasarspanner setup/ })).toBeVisible();
});

test('typing reopens a recoverable error without leaving the search field', async ({ page }) => {
  let attempts = 0;
  await page.route('**/search_index.en.js*', async route => {
    if (++attempts === 1) {
      await route.fulfill({ status: 200, contentType: 'application/javascript', body: 'window.searchIndex = null;' });
    } else {
      await route.continue();
    }
  });
  await page.goto('./');
  const input = page.getByRole('combobox', { name: 'Search' });
  const retry = page.getByRole('button', { name: 'Retry search' });
  await input.fill('quasarspanner');
  await expect(retry).toBeVisible();
  await input.press('Escape');
  await expect(input).toBeFocused();
  await expect(page.locator('[data-search-results]')).toBeHidden();
  await input.fill('batchprobe');
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(page.getByRole('option')).toHaveCount(8);
  await expect(input).toHaveValue('batchprobe');
});
