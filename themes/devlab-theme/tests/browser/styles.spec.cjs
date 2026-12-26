const { test, expect } = require('@playwright/test');

const palettes = {
  light: { background: 'rgb(255, 255, 255)', foreground: 'rgb(17, 24, 39)' },
  dark: { background: 'rgb(11, 17, 32)', foreground: 'rgb(249, 250, 251)' },
};

async function loadSiteStyles(page, source) {
  await page.route('**/site-overrides.css', route => route.fulfill({
    status: 200,
    contentType: 'text/css',
    body: source,
  }));
  // The test server allows same-origin external CSS and rejects inline styles.
  await page.evaluate(() => new Promise((resolve, reject) => {
    const stylesheet = document.createElement('link');
    stylesheet.rel = 'stylesheet';
    stylesheet.href = new URL('site-overrides.css', document.baseURI).href;
    stylesheet.onload = resolve;
    stylesheet.onerror = () => reject(new Error('Site stylesheet failed to load'));
    document.head.appendChild(stylesheet);
  }));
}

for (const colorScheme of ['light', 'dark']) {
  test.describe(`${colorScheme} styles`, () => {
    test.use({ colorScheme });

    test('unlayered site CSS overrides tokens and more specific theme rules', async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('devlab-theme-color-mode', 'system'));
      const response = await page.goto('./');
      expect(response.headers()['content-security-policy']).toContain("style-src 'self'");
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
      await expect(page.locator('body')).toHaveCSS('background-color', palettes[colorScheme].background);
      await expect(page.locator('body')).toHaveCSS('color', palettes[colorScheme].foreground);
      const instructions = page.getByText('Linux installation instructions.', { exact: true });
      await expect(instructions).toHaveCSS('margin-bottom', '0px');

      await loadSiteStyles(page, ':root { --color-accent: #7c3aed; } p { margin-bottom: 17px; }');
      await expect(page.locator('html')).toHaveCSS('--color-accent', '#7c3aed');
      // The theme uses .content-tab-body > :last-child for this margin.
      await expect(instructions).toHaveCSS('margin-bottom', '17px');
      await expect(page.locator('body')).toHaveCSS('background-color', palettes[colorScheme].background);
    });

    test.describe('without JavaScript', () => {
      test.use({ javaScriptEnabled: false });

      test('the system palette and all tab panels remain available', async ({ page }) => {
        await page.goto('./');
        await expect(page.locator('body')).toHaveCSS('background-color', palettes[colorScheme].background);
        await expect(page.locator('body')).toHaveCSS('color', palettes[colorScheme].foreground);
        for (const platform of ['Linux', 'Windows']) {
          await expect(page.getByText(`${platform} installation instructions.`, { exact: true })).toBeVisible();
        }
      });
    });
  });
}

test('a site layer following devlab can customize the theme', async ({ page }) => {
  await page.goto('./');
  await loadSiteStyles(page, `
    @layer devlab, site;
    @layer site {
      :root { --color-accent: #be123c; }
      p { margin-bottom: 19px; }
    }
  `);
  await expect(page.locator('html')).toHaveCSS('--color-accent', '#be123c');
  await expect(page.getByText('Linux installation instructions.', { exact: true })).toHaveCSS('margin-bottom', '19px');
});

test('print rules show every tab panel and restore the light palette', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByText('Windows installation instructions.', { exact: true })).toBeHidden();
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(page.locator('body')).toHaveCSS('color', 'rgb(0, 0, 0)');
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'light');
  await expect(page.locator('.site-header')).toBeHidden();
  for (const platform of ['Linux', 'Windows']) {
    await expect(page.getByText(`${platform} installation instructions.`, { exact: true })).toBeVisible();
    await expect(page.getByText(`${platform} configuration instructions.`, { exact: true })).toBeVisible();
  }
  for (const tablist of await page.getByRole('tablist', { includeHidden: true }).all()) {
    await expect(tablist).toBeHidden();
  }
  await page.emulateMedia({ media: 'screen' });
  await expect(page.getByText('Windows installation instructions.', { exact: true })).toBeHidden();
});
