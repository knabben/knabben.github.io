const { test, expect } = require('@playwright/test');

const guide = 'language-guide/';
const translation = 'fr/guide-des-langues/';

function languageSwitcher(page) {
  const details = page.locator('details.language-switcher');
  return {
    details,
    trigger: details.locator('summary'),
    panel: details.locator('.language-switcher-dropdown'),
  };
}

test('lists the current language and navigates to the matching translated guide', async ({ page }) => {
  const { details, trigger, panel } = languageSwitcher(page);
  await page.goto(guide);
  await expect(trigger).toHaveAccessibleName('Language: EN');
  await expect(panel).toBeHidden();

  await trigger.click();
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('link', { name: 'English' })).toHaveAttribute('aria-current', 'page');

  await trigger.click();
  await expect(details).not.toHaveAttribute('open', '');

  await trigger.click();
  await panel.getByRole('link', { name: 'Français' }).click();
  await expect(page).toHaveURL(translation);
  await expect(trigger).toHaveAccessibleName('Langue: FR');
  await trigger.click();
  await expect(panel.getByRole('link', { name: 'Français' })).toHaveAttribute('aria-current', 'page');
});

test('Escape closes the dropdown and returns focus to its trigger', async ({ page }) => {
  const { details, trigger, panel } = languageSwitcher(page);
  await page.goto(guide);
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(panel).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(panel.getByRole('link', { name: 'English' })).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(details).not.toHaveAttribute('open', '');
  await expect(trigger).toBeFocused();
});

test('closes on outside click or when keyboard focus moves to search', async ({ page }) => {
  const { details, trigger } = languageSwitcher(page);
  await page.goto(guide);
  await trigger.click();
  await expect(details).toHaveAttribute('open', '');
  await page.locator('main h1').click();
  await expect(details).not.toHaveAttribute('open', '');

  await trigger.click();
  await expect(details).toHaveAttribute('open', '');
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.locator('.site-search-input')).toBeFocused();
  await expect(details).not.toHaveAttribute('open', '');
});

test.describe('at 320px', () => {
  test.use({ viewport: { width: 320, height: 600 } });

  for (const themeAvailable of [true, false]) {
    test(`keeps the controls together and the panel in bounds with the theme control ${themeAvailable ? 'available' : 'unavailable'}`, async ({ page }) => {
      if (!themeAvailable) {
        await page.route(/\/js\/theme\.js\?/, route => route.abort());
      }
      await page.goto(guide);
      const { trigger, panel } = languageSwitcher(page);
      const brand = page.locator('.site-logo');
      const menuButton = page.locator('.site-menu-button');
      const themeButton = page.locator('.theme-toggle');
      await expect(menuButton).toBeVisible();
      if (themeAvailable) {
        await expect(themeButton).toBeVisible();
      } else {
        await expect(themeButton).toBeHidden();
      }

      const { y } = await trigger.boundingBox();
      expect(Math.abs((await brand.boundingBox()).y - y)).toBeLessThan(1);
      expect(Math.abs((await menuButton.boundingBox()).y - y)).toBeLessThan(1);
      await trigger.click();
      await expect(panel).toBeVisible();

      const bounds = await panel.boundingBox();
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(600);
    });
  }

  test('the panel grows with its labels and wraps text at the header edge', async ({ page }) => {
    await page.goto(guide);
    const { trigger, panel } = languageSwitcher(page);
    await trigger.click();
    const french = panel.locator('[hreflang="fr"]');
    const initialWidth = (await panel.boundingBox()).width;
    await french.evaluate(link => { link.textContent = 'Français CA'; });
    const wider = await panel.boundingBox();
    expect(wider.width).toBeGreaterThan(initialWidth);

    await french.evaluate(link => { link.textContent = 'Français (version internationale de la documentation OpenMandriva)'; });
    const { width: headerWidth } = await page.locator('.site-header-inner').boundingBox();
    const { width, x } = await panel.boundingBox();
    expect(width).toBeGreaterThan(wider.width);
    expect(width).toBeLessThanOrEqual(headerWidth);
    expect(x).toBeGreaterThanOrEqual(0);
    expect(await panel.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
  });
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('uses native disclosure and follows the translation link', async ({ page }) => {
    const { trigger, panel } = languageSwitcher(page);
    await page.goto(guide);
    await expect(panel).toBeHidden();
    await trigger.click();
    await expect(panel).toBeVisible();
    await panel.getByRole('link', { name: 'Français' }).click();
    await expect(page).toHaveURL(translation);
  });
});
