const { test, expect } = require('@playwright/test');

async function tabToMore(page, more) {
  await expect(more).toBeVisible();
  // Firefox also puts the scrollable results container in the Tab order.
  // Require keyboard reachability without assuming one browser's stop count.
  for (let step = 0; step < 3; step += 1) {
    await page.keyboard.press('Tab');
    if (await more.evaluate(element => element === document.activeElement)) return;
    expect(await page.locator('[data-search]').evaluate(element =>
      element.contains(document.activeElement))).toBe(true);
  }
  await expect(more).toBeFocused();
}

test('all search results are reachable through keyboard-accessible batches', async ({ page }) => {
  await page.goto('./');
  await page.keyboard.press('ControlOrMeta+k');
  const input = page.getByRole('combobox', { name: 'Search' });
  const results = page.getByRole('option');
  const more = page.getByRole('button', { name: 'Show more results' });
  const status = page.locator('[data-search-status]');
  await input.fill('batchprobe');
  await expect(results).toHaveCount(8);
  await expect(status).toHaveText('Showing 8 of 19 results.');
  await tabToMore(page, more);
  await page.keyboard.press('Enter');
  await expect(results).toHaveCount(16);
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute('aria-activedescendant', 'site-search-result-8');
  await expect(status).toHaveText('Showing 16 of 19 results.');
  await tabToMore(page, more);
  await page.keyboard.press('Enter');
  await expect(results).toHaveCount(19);
  await expect(more).toBeHidden();
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute('aria-activedescendant', 'site-search-result-16');
  await expect(status).toHaveText('Showing 19 of 19 results.');
  expect(new Set(await results.evaluateAll(items => items.map(item => item.href))).size).toBe(19);
  await input.press('ArrowDown');
  await expect(input).toHaveAttribute('aria-activedescendant', 'site-search-result-17');
  await input.fill('quasarspanner');
  await expect(results).toHaveCount(1);
  await expect(more).toBeHidden();
  await input.fill('batchprobe');
  await expect(results).toHaveCount(8);
  await expect(status).toHaveText('Showing 8 of 19 results.');
  await input.press('Escape');
  await expect(results).toHaveCount(0);
  await expect(more).toBeHidden();
});

test('leaving the search control closes the results', async ({ page }) => {
  await page.goto('./');
  await page.keyboard.press('ControlOrMeta+k');
  const input = page.getByRole('combobox', { name: 'Search' });
  await input.fill('quasarspanner');
  await expect(page.getByRole('option')).toHaveCount(1);
  await input.press('Tab');
  await expect(input).not.toBeFocused();
  await expect(page.locator('[data-search-results]')).toBeHidden();
});

test('Escape from the more button closes results and restores the search field', async ({ page }) => {
  await page.goto('./');
  await page.keyboard.press('ControlOrMeta+k');
  const input = page.getByRole('combobox', { name: 'Search' });
  await input.fill('batchprobe');
  await expect(page.getByRole('option')).toHaveCount(8);
  await tabToMore(page, page.getByRole('button', { name: 'Show more results' }));
  await page.keyboard.press('Escape');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('batchprobe');
  await expect(page.locator('[data-search-results]')).toBeHidden();
});
