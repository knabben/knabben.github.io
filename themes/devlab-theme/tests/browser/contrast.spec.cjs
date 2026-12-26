const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;

// Composite the actual computed colors, including translucent code surfaces.
// Canvas resolves CSS color-mix()/light-dark() into the browser's rendered sRGB.
async function contrastOf(locator) {
  return locator.evaluateAll(elements => elements.map(element => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    context.fillStyle = 'white';
    context.fillRect(0, 0, 1, 1);
    const ancestors = [];
    for (let parent = element; parent; parent = parent.parentElement) ancestors.unshift(parent);
    for (const parent of ancestors) {
      context.fillStyle = getComputedStyle(parent).backgroundColor;
      context.fillRect(0, 0, 1, 1);
    }
    const background = Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3);
    context.fillStyle = getComputedStyle(element).color;
    context.fillRect(0, 0, 1, 1);
    const foreground = Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3);
    function luminance(color) {
      return color.map(value => value / 255)
        .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
        .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
    }
    const values = [luminance(background), luminance(foreground)].sort((a, b) => a - b);
    return { text: element.textContent.trim().slice(0, 60), foreground, background,
      ratio: (values[1] + 0.05) / (values[0] + 0.05) };
  }));
}

for (const colorScheme of ['light', 'dark']) {
  test.describe(`${colorScheme} content contrast`, () => {
    test.use({ colorScheme });
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('devlab-theme-color-mode', 'system'));
    });

    test('callouts, code metadata and real syntax colors keep readable contrast', async ({ page }) => {
      const response = await page.goto('contrast/');
      expect(response.headers()['content-security-policy']).toContain("script-src 'self'");
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
      // Confirm inline Zola colors are in use; a strict style policy would mask
      // contrast problems by reducing the samples to one inherited text color.
      await expect(page.locator('pre.giallo')).toHaveCount(4);
      const syntax = page.locator('pre.giallo .giallo-l span[style*="color:"]');
      expect(await syntax.count()).toBeGreaterThan(10);
      const syntaxSamples = await contrastOf(syntax);
      expect(new Set(syntaxSamples.map(sample => sample.foreground.join(','))).size).toBeGreaterThan(4);
      const samples = await contrastOf(page.locator(
        '.callout code, .code-block-language, .giallo-ln, pre.giallo .giallo-l span',
      ));
      for (const sample of samples) {
        expect(sample.ratio, JSON.stringify(sample)).toBeGreaterThanOrEqual(4.5);
      }
      const result = await new AxeBuilder({ page })
        .withRules(['color-contrast', 'link-in-text-block']).analyze();
      expect(result.violations).toEqual([]);
    });

    test('inline links stay identifiable while card and button controls keep their styling', async ({ page }) => {
      await page.goto('contrast/');
      for (const link of await page.locator('.content p a:not(.button), .content li a').all()) {
        await expect(link).toHaveCSS('text-decoration-line', 'underline');
        await link.focus();
        await expect(link).toHaveCSS('text-decoration-line', 'underline');
      }
      await expect(page.locator('.content .button')).toHaveCSS('text-decoration-line', 'none');
      await expect(page.locator('.content .card-link')).toHaveCSS('text-decoration-line', 'none');
    });

    for (const outcome of ['success', 'error']) {
      test(`Copy ${outcome} remains visible after its color transition`, async ({ page }) => {
        await page.addInitScript(state => {
          Object.defineProperty(navigator, 'clipboard', { value: {
            writeText: async () => { if (state === 'error') throw new Error('Permission denied'); },
          } });
        }, outcome);
        await page.goto('contrast/');
        const button = page.locator('.code-copy-button').first();
        await button.click();
        await expect(button).toHaveAttribute('data-copy-state', outcome);
        // A color read before the 150ms transition ends sees the old, readable
        // color and would miss the original light-green-on-light failure.
        await page.waitForTimeout(200);
        const [sample] = await contrastOf(button);
        expect(sample.ratio, JSON.stringify(sample)).toBeGreaterThanOrEqual(3);
        await expect(button.locator('..').getByRole('status')).toContainText(
          outcome === 'success' ? 'Code copied' : 'Unable to copy',
        );
      });
    }
  });
}
