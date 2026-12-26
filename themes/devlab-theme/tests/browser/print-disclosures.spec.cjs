const { test, expect } = require('@playwright/test');
const { spawnSync } = require('node:child_process');

const printedContent = [
  'The closed release answer must appear in the printed document.',
  'The nested release answer must also appear in the printed document.',
  'The initially open release option remains open on screen.',
  'The exclusive closed release option is included when printing.',
  'closed-folder-entry.txt',
  'nested-folder-entry.rs',
];

async function disclosureStates(page) {
  return page.locator('main details').evaluateAll(details => details.map(item => item.open));
}

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript', () => {
    test.use({ javaScriptEnabled });

    test('print reveals closed and nested disclosures without changing their open states', async ({ page, browserName }, testInfo) => {
      await page.goto('print-disclosures/');
      const originalStates = await disclosureStates(page);
      expect(originalStates).toEqual([false, false, true, false, false, false]);
      await expect(page.getByText(printedContent[0], { exact: true })).toBeHidden();
      await expect(page.getByText('closed-folder-entry.txt', { exact: true })).toBeHidden();

      await page.emulateMedia({ media: 'print' });
      for (const text of printedContent) {
        await expect(page.getByText(text, { exact: true })).toBeVisible();
      }
      expect(await disclosureStates(page)).toEqual(originalStates);

      // Computed display and element bounds can look correct while a closed
      // disclosure's anonymous content box is still absent from the PDF.
      if (browserName === 'chromium') {
        const pdf = await page.pdf({ format: 'A4' });
        await testInfo.attach('printed-disclosures.pdf', { body: pdf, contentType: 'application/pdf' });
        const extraction = spawnSync('pdftotext', ['-', '-'], { input: pdf, encoding: 'utf8' });
        if (extraction.error) {
          throw new Error('PDF checks require Poppler pdftotext (install poppler-utils on Debian/Ubuntu).', {
            cause: extraction.error,
          });
        }
        expect(extraction.status, extraction.stderr).toBe(0);
        const text = extraction.stdout.replace(/\s+/g, ' ').trim();
        for (const content of printedContent) expect(text).toContain(content);
        expect(await disclosureStates(page)).toEqual(originalStates);
      }

      await page.emulateMedia({ media: 'screen' });
      expect(await disclosureStates(page)).toEqual(originalStates);
      await expect(page.getByText(printedContent[0], { exact: true })).toBeHidden();
      await expect(page.getByText('closed-folder-entry.txt', { exact: true })).toBeHidden();
      await expect(page.getByText(printedContent[2], { exact: true })).toBeVisible();
    });
  });
}
