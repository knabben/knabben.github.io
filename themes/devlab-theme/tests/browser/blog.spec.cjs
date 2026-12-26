const { test, expect } = require('@playwright/test');

test('the latest post spans the grid and bylines remain independently clickable', async ({ page }) => {
  await page.goto('blog/');
  const grid = page.locator('.blog-grid');
  const featured = grid.locator('.blog-card-featured');
  const remaining = grid.locator('.blog-card:not(.blog-card-featured)');

  await expect(featured.getByRole('heading', { name: 'Latest note' })).toBeVisible();
  await expect(remaining).toHaveCount(2);
  expect((await featured.boundingBox()).width).toBe((await grid.boundingBox()).width);
  expect((await remaining.nth(0).boundingBox()).y).toBe((await remaining.nth(1).boundingBox()).y);
  await expect(grid.locator('[rel="tag"], .blog-feed-link')).toHaveCount(0);

  const title = featured.getByRole('link', { name: 'Latest note' });
  const restingBorder = await featured.evaluate(card => getComputedStyle(card).borderTopColor);
  await featured.hover({ position: { x: 6, y: 6 } });
  await expect(featured).not.toHaveCSS('border-top-color', restingBorder);
  await expect(title).toHaveCSS('text-decoration-line', 'none');

  await featured.getByRole('link', { name: 'Maintainer' }).click();
  await expect(page).toHaveURL('authors/maintainer/');
  await page.goBack();
  await featured.click({ position: { x: 6, y: 6 } });
  await expect(page).toHaveURL('blog/latest/');
});

test('article navigation highlights the full cards', async ({ page }) => {
  await page.goto('blog/earlier/');
  const links = page.getByRole('navigation', { name: 'Post navigation' }).getByRole('link');
  await expect(links).toHaveCount(2);
  for (const link of await links.all()) {
    const title = link.locator('.docs-prev-next-title');
    const color = await title.evaluate(element => getComputedStyle(element).color);
    const border = await link.evaluate(element => getComputedStyle(element).borderTopColor);
    await link.hover({ position: { x: 6, y: 6 } });
    await expect(link).not.toHaveCSS('border-top-color', border);
    await expect(link).toHaveCSS('text-decoration-line', 'none');
    await expect(title).toHaveCSS('color', color);
  }
});

test('desktop articles retain the TOC next to the footer at the end of the page', async ({ page, request }) => {
  await page.goto('blog/latest/');
  const toc = page.locator('.blog-toc');
  await expect(toc.getByRole('link', { name: 'Overview' })).toBeVisible();
  await expect(page.locator('.blog-toc-inline')).toBeHidden();
  const subscribe = page.getByRole('link', { name: 'RSS (Subscribe to the blog)' });
  await expect(subscribe).toBeVisible();
  await expect(subscribe).toHaveText('RSS');
  const breadcrumbs = await page.locator('.blog-article .breadcrumbs').boundingBox();
  const heading = await page.getByRole('heading', { name: 'Latest note' }).boundingBox();
  const feedLink = await subscribe.boundingBox();
  expect(feedLink.y).toBeGreaterThanOrEqual(breadcrumbs.y + breadcrumbs.height);
  expect(feedLink.y + feedLink.height).toBeLessThanOrEqual(heading.y);
  expect(feedLink.x + feedLink.width).toBeCloseTo(breadcrumbs.x + breadcrumbs.width);
  const feed = await request.get(await subscribe.getAttribute('href'));
  expect(feed.ok()).toBe(true);
  expect(await feed.text()).toContain('Latest note');

  const footer = page.getByRole('contentinfo');
  await expect(footer).toBeVisible();
  await expect(page.locator('main').getByRole('contentinfo')).toHaveCount(0);
  await page.locator('.blog-article').evaluate(article => { article.style.minBlockSize = '140vh'; });
  const bottoms = await toc.evaluate(aside => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    const footerBounds = document.querySelector('.blog-footer').getBoundingClientRect();
    const tocBounds = aside.getBoundingClientRect();
    return {
      scroll: window.scrollY,
      topOffset: tocBounds.top - parseFloat(getComputedStyle(aside).top),
      inlineGap: tocBounds.left - footerBounds.right,
    };
  });
  expect(bottoms.scroll).toBeGreaterThan(0);
  expect(Math.abs(bottoms.topOffset)).toBeLessThan(1);
  expect(bottoms.inlineGap).toBeGreaterThanOrEqual(0);
});

test('blog pagination exposes icon buttons with accessible direction labels', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await page.goto('blog/');
  const navigation = page.getByRole('navigation', { name: 'Pagination' });
  const next = navigation.getByRole('link', { name: 'Next' });
  await expect(next).toHaveText('');
  expect((await next.boundingBox()).width).toBeGreaterThanOrEqual(44);
  await next.click();
  await expect(page).toHaveURL('blog/page/2/');
  const previous = navigation.getByRole('link', { name: 'Previous' });
  await expect(previous).toHaveText('');
  await previous.click();
  await expect(page).toHaveURL('blog/');
});

test.describe('on a narrow screen without JavaScript', () => {
  test.use({ viewport: { width: 390, height: 820 }, javaScriptEnabled: false });

  test('the cards stack and article navigation and topics expand natively', async ({ page }) => {
    await page.goto('blog/');
    const cards = page.locator('.blog-card');
    await expect(cards).toHaveCount(3);
    const first = await cards.nth(0).boundingBox();
    const second = await cards.nth(1).boundingBox();
    expect(second.width).toBe(first.width);
    expect(second.y).toBeGreaterThan(first.y + first.height);

    await cards.nth(0).getByRole('link', { name: 'Latest note' }).click();
    await expect(page).toHaveURL('blog/latest/');
    await expect(page.getByRole('link', { name: 'RSS (Subscribe to the blog)' })).toBeVisible();
    const toc = page.locator('.blog-toc-inline');
    const topics = page.locator('.blog-article-topics');
    await expect(toc.getByRole('link', { name: 'Overview' })).toBeHidden();
    await toc.locator('summary').click();
    await expect(toc.getByRole('link', { name: 'Overview' })).toBeVisible();
    await expect(topics.getByRole('link', { name: 'release' })).toBeHidden();
    await topics.locator('summary').click();
    await topics.getByRole('link', { name: 'release' }).click();
    await expect(page).toHaveURL('tags/release/');
  });
});
