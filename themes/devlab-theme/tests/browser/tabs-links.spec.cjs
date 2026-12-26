const { test, expect } = require('@playwright/test');

const tablist = (page, name) => page.getByRole('tablist', { name, exact: true });
const tab = (page, group, name) => tablist(page, group).getByRole('tab', { name, exact: true });

async function expectPlatform(page, value) {
  for (const group of ['Install platform', 'Configure platform']) {
    await expect(tab(page, group, value)).toHaveAttribute('aria-selected', 'true');
  }
}

test('a URL choice on a later synchronized group overrides storage without changing it', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('devlab-tabs-selection-v1:link-platform', 'linux'));
  await page.goto('tab-links/?platform=windows&package-manager=npm&keep=hello%20world');
  await expectPlatform(page, 'Windows');
  await expect(tab(page, 'Package manager', 'npm')).toHaveAttribute('aria-selected', 'true');
  expect(await page.evaluate(() => localStorage.getItem('devlab-tabs-selection-v1:link-platform'))).toBe('linux');
  const initial = new URL(page.url());
  expect(initial.searchParams.get('keep')).toBe('hello world');
  await tab(page, 'Install platform', 'Linux').click();
  await expectPlatform(page, 'Linux');
  expect(new URL(page.url()).searchParams.get('platform')).toBe('linux');
  expect(new URL(page.url()).searchParams.get('keep')).toBe('hello world');
  expect(new URL(page.url()).searchParams.get('package-manager')).toBe('npm');
});

test('Back and Forward restore tab choices including the initial URL without a query', async ({ page }) => {
  await page.goto('tab-links/?keep=yes');
  await expectPlatform(page, 'Linux');
  await tab(page, 'Install platform', 'Windows').click();
  await expectPlatform(page, 'Windows');
  await tab(page, 'Package manager', 'npm').click();
  await expect(tab(page, 'Package manager', 'npm')).toHaveAttribute('aria-selected', 'true');
  await page.goBack();
  await expectPlatform(page, 'Windows');
  await expect(tab(page, 'Package manager', 'pnpm')).toHaveAttribute('aria-selected', 'true');
  await page.goBack();
  expect(new URL(page.url()).searchParams.has('platform')).toBe(false);
  await expectPlatform(page, 'Linux');
  await page.goForward();
  await expectPlatform(page, 'Windows');
  await page.goForward();
  await expect(tab(page, 'Package manager', 'npm')).toHaveAttribute('aria-selected', 'true');
});

test('invalid values fall back safely and a query can select a value offered by a synchronized peer', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('devlab-tabs-selection-v1:link-platform', 'windows'));
  await page.goto('tab-links/?platform=unavailable&package-manager=unavailable');
  await expectPlatform(page, 'Windows');
  await expect(tab(page, 'Package manager', 'pnpm')).toHaveAttribute('aria-selected', 'true');
  await page.goto('tab-links/?platform=mac');
  await expect(tab(page, 'Other platforms', 'macOS')).toHaveAttribute('aria-selected', 'true');
  // Groups without macOS retain their own fallback rather than selecting a missing panel.
  await expectPlatform(page, 'Windows');
  await tab(page, 'Other platforms', 'Windows').click();
  expect(new URL(page.url()).searchParams.get('platform')).toBe('windows');
  await tab(page, 'Other platforms', 'macOS').click();
  expect(new URL(page.url()).searchParams.get('platform')).toBe('mac');
  await page.reload();
  await expect(tab(page, 'Other platforms', 'macOS')).toHaveAttribute('aria-selected', 'true');
});

test('a fragment reveals its hidden panel and synchronized peers before scrolling', async ({ page }) => {
  await page.goto('tab-links/?platform=linux#windows-install');
  await expectPlatform(page, 'Windows');
  await expect(page.locator('#windows-install')).toBeVisible();
  await expect(page.locator('#windows-install')).toBeInViewport();
  // A deliberate choice removes only a fragment that would select a hidden panel on reload.
  await tab(page, 'Install platform', 'Linux').click();
  expect(new URL(page.url()).hash).toBe('');
  expect(new URL(page.url()).searchParams.get('platform')).toBe('linux');
  await expectPlatform(page, 'Linux');
  await page.goBack();
  await expectPlatform(page, 'Windows');
  await expect(page.locator('#windows-install')).toBeVisible();
  await page.goForward();
  await expectPlatform(page, 'Linux');
  await page.evaluate(() => { location.hash = 'windows-config'; });
  await expectPlatform(page, 'Windows');
  await expect(page.locator('#windows-config')).toBeInViewport();
});

test('a heading inside nested hidden panels reveals each containing group', async ({ page }) => {
  await page.goto('tab-links/#nested-advanced');
  await expect(tab(page, 'Outer instructions', 'Details')).toHaveAttribute('aria-selected', 'true');
  await expect(tab(page, 'Inner instructions', 'Advanced')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#nested-advanced')).toBeVisible();
  await expect(page.locator('#nested-advanced')).toBeInViewport();
  await tab(page, 'Inner instructions', 'Basic').click();
  expect(new URL(page.url()).hash).toBe('');
  expect(new URL(page.url()).searchParams.get('inner')).toBe('basic');
  expect(new URL(page.url()).searchParams.get('outer')).toBe('details');
  await page.reload();
  await expect(tab(page, 'Outer instructions', 'Details')).toHaveAttribute('aria-selected', 'true');
  await expect(tab(page, 'Inner instructions', 'Basic')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('Basic nested instructions.', { exact: true })).toBeVisible();
});

test('query tab choices preserve unrelated fragments and ordinary groups keep URLs unchanged', async ({ page }) => {
  await page.goto('tab-links/?keep=yes#unrelated');
  await tab(page, 'Install platform', 'Windows').click();
  expect(new URL(page.url()).hash).toBe('#unrelated');
  expect(new URL(page.url()).searchParams.get('keep')).toBe('yes');
  await page.goto('./?keep=yes#install');
  const before = page.url();
  await tab(page, 'Install platform', 'Windows').click();
  expect(page.url()).toBe(before);
});

test('panel fragments work and malformed percent escapes do not break tab controls', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('tab-links/?platform=windows#%E0%A4%A');
  await expectPlatform(page, 'Windows');
  await tab(page, 'Install platform', 'Linux').click();
  const windowsPanel = await tab(page, 'Install platform', 'Windows').getAttribute('aria-controls');
  await page.evaluate(id => { location.hash = id; }, windowsPanel);
  await expectPlatform(page, 'Windows');
  await expect(page.locator(`#${windowsPanel}`)).toBeVisible();
  await tab(page, 'Install platform', 'Linux').click();
  expect(new URL(page.url()).hash).toBe('');
  expect(errors).toEqual([]);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });
  test('URL parameters and fragments leave every authored panel readable', async ({ page }) => {
    await page.goto('tab-links/?platform=windows#linux-install');
    await expect(page.locator('#linux-install')).toBeVisible();
    await expect(page.locator('#windows-install')).toBeVisible();
    await expect(page.locator('#nested-advanced')).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(0);
  });
});
