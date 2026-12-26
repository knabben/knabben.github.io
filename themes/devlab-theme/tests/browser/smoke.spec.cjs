const { test, expect } = require('@playwright/test');

test('external initializers run under a strict CSP', async ({ page }) => {
  const violations = [];
  const errors = [];
  page.on('console', message => {
    if (message.type() === 'error' && /content security policy/i.test(message.text())) {
      violations.push(message.text());
    }
  });
  page.on('pageerror', error => errors.push(error.message));

  const response = await page.goto('./');
  expect(response.headers()['content-security-policy']).toContain("script-src 'self'");
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Dark theme', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme-mode', 'system');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await page.locator('script:not([src])').count()).toBe(0);
  expect(violations).toEqual([]);
  expect(errors).toEqual([]);
});

test('tabs support the keyboard and synchronize persisted platform choices', async ({ page }) => {
  await page.goto('./');
  const install = page.getByRole('tablist', { name: 'Install platform' });
  const configure = page.getByRole('tablist', { name: 'Configure platform' });
  await expect(install.getByRole('tab', { name: 'Linux' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('Windows installation instructions.', { exact: true })).toBeHidden();

  await install.getByRole('tab', { name: 'Linux' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(install.getByRole('tab', { name: 'Windows' })).toBeFocused();
  await expect(configure.getByRole('tab', { name: 'Windows' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('Windows configuration instructions.', { exact: true })).toBeVisible();
  await expect(page.getByText('Linux configuration instructions.', { exact: true })).toBeHidden();

  await page.reload();
  await expect(install.getByRole('tab', { name: 'Windows' })).toHaveAttribute('aria-selected', 'true');
  await expect(configure.getByRole('tab', { name: 'Windows' })).toHaveAttribute('aria-selected', 'true');
  await install.getByRole('tab', { name: 'Windows' }).focus();
  await page.keyboard.press('Home');
  await expect(install.getByRole('tab', { name: 'Linux' })).toBeFocused();
  await expect(configure.getByRole('tab', { name: 'Linux' })).toHaveAttribute('aria-selected', 'true');
});

test('Ctrl+K loads the real search index lazily and opens a result with the keyboard', async ({ page }) => {
  const indexRequests = [];
  page.on('request', request => {
    if (request.url().includes('/search_index.')) indexRequests.push(request.url());
  });
  await page.goto('./');
  expect(indexRequests).toEqual([]);

  await page.keyboard.press('ControlOrMeta+k');
  const input = page.getByRole('combobox', { name: 'Search' });
  await expect(input).toBeFocused();
  await input.fill('quasarspanner');
  const result = page.getByRole('option', { name: /Quasarspanner setup/ });
  await expect(result).toBeVisible();
  expect(indexRequests).toHaveLength(1);
  await page.keyboard.press('Escape');
  await expect(result).toBeHidden();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(result).toBeVisible();
  expect(indexRequests).toHaveLength(1);
  await page.keyboard.press('ArrowDown');
  await expect(input).toHaveAttribute('aria-activedescendant', await result.getAttribute('id'));
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/smoke\/docs\/advanced\/needle\/$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Quasarspanner setup' })).toBeVisible();
});

test.describe('mobile navigation', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('keyboard focus stays in the menu and returns to the opener', async ({ page }) => {
    await page.goto('docs/advanced/needle/');
    const opener = page.getByRole('button', { name: 'Open menu', exact: true });
    const menu = page.getByRole('dialog', { name: 'Mobile navigation', exact: true });
    await opener.focus();
    await page.keyboard.press('Enter');
    await expect(opener).toHaveAttribute('aria-expanded', 'true');
    await expect(menu).toBeVisible();
    const close = menu.getByRole('button', { name: 'Close menu', exact: true });
    await expect(close).toBeFocused();
    await expect(page.locator('main')).toHaveJSProperty('inert', true);
    await expect(menu.getByRole('link', { name: 'Quasarspanner setup', exact: true })).toBeVisible();

    // The close control is first; reverse Tab must wrap inside the dialog.
    await page.keyboard.press('Shift+Tab');
    await expect(close).not.toBeFocused();
    expect(await menu.evaluate(element => element.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(opener).toBeFocused();
    await expect(opener).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('main')).toHaveJSProperty('inert', false);
  });
});

test('documentation cards highlight their full area and active pages highlight their navigation row', async ({ page }) => {
  await page.goto('docs/');
  const card = page.locator('.docs-overview-card').first();
  const title = card.getByRole('heading', { name: 'Advanced guides' });
  const idleBorder = await card.evaluate(node => getComputedStyle(node).borderColor);
  const titleColor = await title.evaluate(node => getComputedStyle(node).color);

  await card.hover({ position: { x: 6, y: 6 } });
  await expect(card).not.toHaveCSS('border-color', idleBorder);
  await expect(title).toHaveCSS('color', titleColor);
  await page.keyboard.press('Tab');
  await card.focus();
  await expect(card).toHaveCSS('outline-style', 'solid');

  await card.click({ position: { x: 6, y: 6 } });
  await expect(page).toHaveURL('docs/advanced/');
  const selected = page.locator('.docs-sidebar .docs-nav-link[aria-current="page"]');
  await expect(selected).toBeVisible();
  await expect(selected).toHaveCSS('box-shadow', /inset/);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false, reducedMotion: 'reduce', viewport: { width: 390, height: 844 } });

  test('tab content and nested documentation links remain usable', async ({ page }) => {
    await page.goto('./');
    await expect(page.getByText('This content remains readable without JavaScript.', { exact: true })).toBeVisible();
    for (const platform of ['Linux', 'Windows']) {
      await expect(page.getByText(`${platform} installation instructions.`, { exact: true })).toBeVisible();
      await expect(page.getByText(`${platform} configuration instructions.`, { exact: true })).toBeVisible();
    }
    await expect(page.getByRole('tab')).toHaveCount(0);
    const opener = page.getByRole('button', { name: 'Open menu', exact: true });
    const menu = page.getByRole('dialog', { name: 'Mobile navigation', exact: true });
    await opener.press('Enter');
    await menu.getByRole('link', { name: 'Documentation', exact: true }).press('Enter');
    await expect(page).toHaveURL('docs/');
    await expect(page.locator('.docs-sidebar')).toBeHidden();
    await opener.press('Enter');
    const disclosure = menu.locator('[data-docs-nav-disclosure]').first();
    const summary = disclosure.locator('summary');
    await expect(summary).toBeVisible();
    await expect(disclosure).not.toHaveAttribute('open', '');
    await summary.press('Enter');
    await expect(disclosure).toHaveAttribute('open', '');
    await menu.getByRole('link', { name: 'Quasarspanner setup', exact: true }).press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Quasarspanner setup' })).toBeVisible();
    await expect(menu).toBeHidden();
  });
});
