const { test, expect } = require('@playwright/test');

test.use({ viewport: { width: 390, height: 844 } });

test('a deep link renders the requested edition and preview before enhancement', async ({ page }) => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  await page.route('**/js/downloads.js*', async route => {
    await pending;
    await route.continue();
  });
  const images = [];
  page.on('request', request => {
    if (request.resourceType() === 'image') images.push(new URL(request.url()).pathname);
  });

  try {
    await page.goto('downloads/?de=gnome&arch=znver1#rock', { waitUntil: 'commit' });
    const rock = page.getByRole('heading', { name: 'Rock', exact: true });
    const picture = page.locator('.dl-edition-media:visible img');
    await expect(rock).toBeVisible();
    await expect(page.getByRole('heading', { name: 'ROME', exact: true })).toBeHidden();
    await expect(page.getByText('AMD Zen build')).toBeVisible();
    await expect(picture).toHaveCount(1);
    await expect(picture).toHaveAttribute('src', /demo-avatar\.svg$/);
    await expect.poll(() => images.some(path => path.endsWith('/demo-avatar.svg'))).toBe(true);
    expect(images.some(path => /devlab-docs-preview|devlab-starter-preview/.test(path))).toBe(false);
    const position = await rock.boundingBox();
    const bounds = await picture.boundingBox();
    expect(bounds.width / bounds.height).toBeCloseTo(1.6, 2);

    release();
    await expect(page.getByRole('tab', { name: 'Rock', selected: true })).toBeVisible();
    await expect(rock.boundingBox()).resolves.toEqual(position);
    await expect(page.getByRole('tab', { name: 'GNOME', selected: true })).toBeVisible();
    const download = page.locator('.dl-de-panel:visible summary');
    expect((await download.boundingBox()).y).toBeLessThan(bounds.y);

    await page.getByRole('tab', { name: 'Plasma', exact: true }).click();
    await expect(picture).toHaveAttribute('src', /devlab-starter-preview\.svg$/);
    await expect.poll(() => images.some(path => path.endsWith('/devlab-starter-preview.svg'))).toBe(true);
    expect(images.some(path => path.includes('devlab-docs-preview'))).toBe(false);

    await page.getByRole('tab', { name: 'ROME', exact: true }).click();
    await expect(picture).toHaveAttribute('src', /devlab-docs-preview\.jpg$/);
  } finally {
    release();
  }
});

test('a responsive raster preview keeps the stage aspect ratio', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 940 });
  await page.goto('downloads/');
  const picture = page.locator('.dl-edition-media:visible img');
  await expect(picture).toHaveAttribute('srcset', /480w/);
  await expect(picture).toHaveAttribute('height', /[1-9]\d*/);
  await expect.poll(() => picture.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
  const box = await picture.boundingBox();
  expect(box.width / box.height).toBeCloseTo(1.6, 2);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('edition and desktop links lead to usable download menus', async ({ page }) => {
    await page.goto('downloads/#rock');
    await expect(page.getByRole('heading', { name: 'Rock', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'ROME', exact: true })).toBeHidden();
    await expect(page.locator('.dl-edition-media:visible img')).toHaveAttribute('src', /devlab-starter-preview\.svg$/);
    await page.getByRole('link', { name: 'GNOME', exact: true }).click();
    await page.locator('.dl-edition:visible .dl-de-panel:visible summary').click();
    await expect(page.getByRole('link', { name: 'GNOME Zen ISO' })).toBeVisible();
  });
});
