const { test, expect } = require('@playwright/test');

async function searchPreview(page, query) {
  await page.goto('./');
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('combobox', { name: 'Search' }).fill(query);
  const result = page.getByRole('option', { name: /Excerpt preview/ });
  await expect(result).toBeVisible();
  return result.locator('.site-search-result-description');
}

async function replacePreviewDocument(page, fields, titlePrefix = 'Excerpt preview') {
  await page.route('**/search_index.en.js*', async route => {
    const response = await route.fetch();
    const source = await response.text();
    // Keep the real Zola index and ranking. Only the optional preview fields
    // change, as they can in site-supplied search indexes.
    const update = `\nfor (const doc of Object.values(window.searchIndex.documentStore.docs)) {
      if (doc.title.startsWith(${JSON.stringify(titlePrefix)})) Object.assign(doc, ${JSON.stringify(fields)});
    }`;
    await route.fulfill({ response, body: source + update });
  });
}

test('results show bounded context around the query instead of the page introduction', async ({ page }) => {
  const preview = await searchPreview(page, 'GLIMMERNEEDLE');
  const text = await preview.textContent();
  expect(text).toContain('Glimmerneedle is the detail');
  expect(text).not.toContain('The beginning of this page');
  expect(text.startsWith('…')).toBe(true);
  expect(text.endsWith('…')).toBe(true);
  expect(text.length).toBeLessThanOrEqual(180);
  await expect(preview.locator('mark')).toHaveText(['Glimmerneedle']);
});

test('literal highlights support several terms and Unicode case differences', async ({ page }) => {
  const preview = await searchPreview(page, 'BEACONWORD CAFÉLUMINA');
  await expect(preview.locator('mark')).toHaveText(['Beaconword', 'Cafélumina']);
});

for (const query of ['literal[brackets]', 'a+b', '$value']) {
  test(`regular expression characters remain literal in the query ${query}`, async ({ page }) => {
    const preview = await searchPreview(page, query);
    await expect(preview.locator('mark')).toHaveText([query]);
  });
}

test('HTML-looking text in an excerpt remains text', async ({ page }) => {
  const preview = await searchPreview(page, 'xssneedle');
  await expect(preview).toContainText('<img src=x onerror="window.__searchXss=true"> & "quoted"');
  await expect(preview.locator('img, script, iframe')).toHaveCount(0);
  expect(await page.evaluate(() => window.__searchXss)).toBeUndefined();
  await expect(preview.locator('mark')).toHaveText(['xssneedle']);
});

test('encoded examples decode once and remain inert text', async ({ page }) => {
  await replacePreviewDocument(page, {
    body: 'xssneedle &amp;lt;script&amp;gt; &lt;img src=x onerror=&quot;window.__searchXss=true&quot;&gt; &amp; &#34;quoted&#34; &#x1F600; &#X1F984;',
  });
  const preview = await searchPreview(page, 'xssneedle');
  await expect(preview).toHaveText('xssneedle &lt;script&gt; <img src=x onerror="window.__searchXss=true"> & "quoted" 😀 🦄');
  await expect(preview.locator('img, script, iframe')).toHaveCount(0);
  expect(await page.evaluate(() => window.__searchXss)).toBeUndefined();
});

test('invalid numeric references stay literal in the preview', async ({ page }) => {
  await replacePreviewDocument(page, {
    body: 'xssneedle &#0; &#xD800; &#x110000; &#99999999999999999999999999; &unknown; &#65; &#x41;',
  });
  const preview = await searchPreview(page, 'xssneedle');
  await expect(preview).toHaveText('xssneedle &#0; &#xD800; &#x110000; &#99999999999999999999999999; &unknown; A A');
});

test('a stemming-only match retains the page description', async ({ page }) => {
  const preview = await searchPreview(page, 'configuring');
  await expect(preview).toHaveText('Fallback description for the search preview.');
  await expect(preview.locator('mark')).toHaveCount(0);
});

test('an index without stored page text retains the page description', async ({ page }) => {
  await replacePreviewDocument(page, { body: null });
  const preview = await searchPreview(page, 'glimmerneedle');
  await expect(preview).toHaveText('Fallback description for the search preview.');
});

test('non-string stored page text retains the page description', async ({ page }) => {
  await replacePreviewDocument(page, { body: 7 });
  const preview = await searchPreview(page, 'glimmerneedle');
  await expect(preview).toHaveText('Fallback description for the search preview.');
});

test('a result without body or description retains its URL', async ({ page }) => {
  await replacePreviewDocument(page, { body: '', description: ' \n ' });
  const preview = await searchPreview(page, 'glimmerneedle');
  await expect(preview).toHaveText(/\/smoke\/search-excerpt\/$/);
});

test('excerpt boundaries preserve emoji characters', async ({ page }) => {
  await replacePreviewDocument(page, {
    body: '😀'.repeat(119) + 'x😀emojiworkbench' + '😀'.repeat(120),
  });
  const preview = await searchPreview(page, 'emojiworkbench');
  const text = await preview.textContent();
  expect(text.length).toBeLessThanOrEqual(180);
  expect(text).toContain('😀');
  expect(text).not.toMatch(/[\uD800-\uDFFF]/u);
  await expect(preview.locator('mark')).toHaveText(['emojiworkbench']);
});

test('loading more results retains highlights for the current query', async ({ page }) => {
  await replacePreviewDocument(page, { body: 'The batchprobe term appears here.' }, 'Batchprobe');
  await page.goto('./');
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('combobox', { name: 'Search' }).fill('batchprobe');
  const results = page.getByRole('option');
  await expect(results).toHaveCount(8);
  await expect(results.locator('mark')).toHaveCount(8);
  await page.getByRole('button', { name: 'Show more results' }).click();
  await expect(results).toHaveCount(16);
  await expect(results.locator('mark')).toHaveCount(16);
  await page.getByRole('combobox', { name: 'Search' }).fill('glimmerneedle');
  await expect(page.getByRole('option', { name: /Excerpt preview/ }).locator('mark')).toHaveText(['Glimmerneedle']);
});
