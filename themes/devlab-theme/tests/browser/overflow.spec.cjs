const { test, expect } = require('@playwright/test');
const { default: AxeBuilder } = require('@axe-core/playwright');

async function reachWithTab(page, target) {
  await page.locator('main').focus();
  for (let index = 0; index < 30; index++) {
    await page.keyboard.press('Tab');
    if (await target.evaluate(element => element === document.activeElement)) return;
  }
  await expect(target).toBeFocused();
}

async function assertHorizontalKeyboardScroll(page, target) {
  const dimensions = await target.evaluate(element => ({ width: element.clientWidth, total: element.scrollWidth }));
  expect(dimensions.total).toBeGreaterThan(dimensions.width + 1);
  await reachWithTab(page, target);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => target.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
}

async function assertDiagramFallback(page, state) {
  const diagram = page.locator('[data-devlab-diagram]');
  await expect(diagram).toHaveAttribute('data-diagram-state', state);
  const stage = diagram.getByRole('region', { name: 'Build pipeline' });
  await expect(stage).not.toHaveAttribute('aria-busy', 'true');
  await expect(stage.getByText('Diagram could not be rendered.')).toBeVisible();
  const source = stage.locator('[data-devlab-diagram-source]');
  await expect(source).toBeVisible();
  await expect(source).toContainText('Unbrokenconfigurationvaluewithfortycharacters');
  await expect(source).toHaveAttribute('tabindex', '0');
  await assertHorizontalKeyboardScroll(page, source);
}

test.use({ viewport: { width: 320, height: 900 } });

test('overflow enhancement loads for actual content and leaves ordinary pages alone', async ({ page }) => {
  await page.goto('./');
  await expect(page.locator('script[src*="/content-overflow.js"]')).toHaveCount(0);
  await page.goto('overflow/');
  await expect(page.locator('script[src*="/content-overflow.js"]')).toHaveCount(1);
});

test('wide tables and SVG diagrams can be reached and scrolled with the keyboard', async ({ page }) => {
  await page.goto('overflow/');
  const ordinary = page.locator('main table').first();
  await expect(ordinary).toHaveAttribute('tabindex', '0');
  await assertHorizontalKeyboardScroll(page, ordinary);
  const diagram = page.locator('[data-devlab-diagram]');
  await expect(diagram).toHaveAttribute('data-diagram-state', 'ready');
  await expect(diagram.locator('[data-devlab-diagram-source]')).toBeHidden();
  const stage = diagram.locator('[data-devlab-diagram-stage]');
  const svg = stage.locator('svg');
  await expect(svg.locator('[data-from="source"][data-to="output"]')).toHaveCount(1);
  const labelSize = await svg.evaluate(element => {
    const label = element.querySelector('text');
    return parseFloat(getComputedStyle(label).fontSize) * element.getBoundingClientRect().width / element.viewBox.baseVal.width;
  });
  expect(labelSize).toBeGreaterThanOrEqual(16);
  await expect(stage).toHaveAttribute('tabindex', '0');
  await assertHorizontalKeyboardScroll(page, stage);
  await expect(stage).toHaveCSS('outline-style', 'solid');
});

test('fitting content loses automatic tab stops after resize and overflow returns on a narrow viewport', async ({ page }) => {
  await page.goto('overflow/');
  const ordinary = page.locator('main table').first();
  const narrow = page.locator('main table').nth(1);
  const stage = page.locator('[data-devlab-diagram-stage]');
  await expect(page.locator('[data-devlab-diagram]')).toHaveAttribute('data-diagram-state', 'ready');
  await expect(ordinary).toHaveAttribute('tabindex', '0');
  await expect(narrow).not.toHaveAttribute('tabindex', '0');
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(ordinary).not.toHaveAttribute('tabindex', '0');
  await expect(stage).not.toHaveAttribute('tabindex', '0');
  await page.setViewportSize({ width: 320, height: 900 });
  await expect(ordinary).toHaveAttribute('tabindex', '0');
  await expect(stage).toHaveAttribute('tabindex', '0');
});

test('author-provided tabindex values are preserved initially and after a runtime change', async ({ page }) => {
  await page.goto('overflow/');
  const authored = page.getByRole('table', { name: 'Author-controlled table' });
  await expect(authored).toHaveAttribute('tabindex', '-1');
  const ordinary = page.locator('main table').first();
  await expect(ordinary).toHaveAttribute('tabindex', '0');
  await ordinary.evaluate(element => element.setAttribute('tabindex', '-1'));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.setViewportSize({ width: 320, height: 900 });
  await expect(authored).toHaveAttribute('tabindex', '-1');
  await expect(ordinary).toHaveAttribute('tabindex', '-1');
});

test('a named wrapper owns the single keyboard stop for its table', async ({ page }) => {
  await page.goto('overflow/');
  const wrapper = page.getByRole('region', { name: 'Download formats & "platforms"' });
  await expect(wrapper).toHaveAttribute('tabindex', '0');
  await expect(wrapper.locator('table')).not.toHaveAttribute('tabindex', '0');
  await assertHorizontalKeyboardScroll(page, wrapper);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(wrapper).not.toHaveAttribute('tabindex', '0');
});

test('a renderer loading error restores the keyboard-scrollable diagram source', async ({ page }) => {
  await page.route('**/vendor/beautiful-mermaid/*', route => route.abort());
  await page.goto('overflow/');
  await assertDiagramFallback(page, 'error');
});

test('diagram source is visible when the diagram loader fails', async ({ page }) => {
  await page.route('**/js/diagrams.js*', route => route.abort());
  await page.goto('overflow/');
  await assertDiagramFallback(page, 'fallback');
});

test('tag targets have enough width and height even for one-character labels', async ({ page }) => {
  await page.goto('overflow/');
  const sizes = await page.locator('.post-tags a').evaluateAll(elements => elements.map(element => {
    const { width, height } = element.getBoundingClientRect();
    return { width, height };
  }));
  expect(sizes).toHaveLength(3);
  for (const { width, height } of sizes) {
    expect(width).toBeGreaterThanOrEqual(24);
    expect(height).toBeGreaterThanOrEqual(24);
  }
  const scan = await new AxeBuilder({ page }).include('.post-tags').withRules(['target-size']).analyze();
  expect(scan.violations).toEqual([]);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the explicit named table wrapper stays keyboard-scrollable', async ({ page }) => {
    await page.goto('overflow/');
    const wrapper = page.getByRole('region', { name: 'Download formats & "platforms"' });
    await expect(wrapper).toHaveAttribute('tabindex', '0');
    await assertHorizontalKeyboardScroll(page, wrapper);
  });

  test('diagram source stays visible and keyboard-scrollable', async ({ page }) => {
    await page.goto('overflow/');
    await assertDiagramFallback(page, 'fallback');
  });
});
