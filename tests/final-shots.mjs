import { chromium } from 'playwright-core';
import fs from 'node:fs/promises';

const PID = 'prj_25badf7a4c610622';
const OUT = new URL('../docs/screenshots/', import.meta.url).pathname;
await fs.mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

await page.goto('http://127.0.0.1:4123/#/', { waitUntil: 'networkidle' });
await page.waitForTimeout(800);
await page.screenshot({ path: OUT + '01-projects.png', fullPage: true });

await page.goto(`http://127.0.0.1:4123/#/p/${PID}/templates`, { waitUntil: 'networkidle' });
await page.waitForTimeout(900);
await page.screenshot({ path: OUT + '02-templates.png', fullPage: true });

// detail with real desktop screenshot
const hex = page.locator('.tcard', { hasText: 'Hexashop' }).first();
await hex.locator('h3').click();
await page.waitForTimeout(700);
await page.screenshot({ path: OUT + '03-detail.png', fullPage: false });
await page.locator('[data-close]').click();

// compare: select the two approved candidates in localStorage and reload
await page.evaluate((pid) => {
  const ids = window.__studioCompareIds;
  localStorage.setItem(`studio-compare-${pid}`, JSON.stringify(ids));
}, PID).catch(() => {});
// fallback: read ids from page state by checking boxes
await page.waitForTimeout(200);
const cards = page.locator('.tcard');
for (const name of ['Hexashop', 'Zay Shop']) {
  const card = page.locator('.tcard', { hasText: name }).first();
  const cb = card.locator('[data-compare]');
  if (!(await cb.isChecked())) await cb.check();
}
await page.click('#compare-selected');
await page.waitForTimeout(1000);
await page.screenshot({ path: OUT + '04-compare.png', fullPage: true });

await page.goto(`http://127.0.0.1:4123/#/p/${PID}/lock`, { waitUntil: 'networkidle' });
await page.waitForTimeout(800);
await page.screenshot({ path: OUT + '05-lock.png', fullPage: true });

await page.goto(`http://127.0.0.1:4123/#/p/${PID}/build`, { waitUntil: 'networkidle' });
await page.waitForTimeout(800);
await page.screenshot({ path: OUT + '06-build.png', fullPage: true });

await page.goto(`http://127.0.0.1:4123/#/p/${PID}/review`, { waitUntil: 'networkidle' });
await page.waitForTimeout(1000);
await page.screenshot({ path: OUT + '07-review.png', fullPage: true });

await page.setViewportSize({ width: 390, height: 844 });
await page.goto(`http://127.0.0.1:4123/#/p/${PID}/templates`, { waitUntil: 'networkidle' });
await page.waitForTimeout(800);
await page.screenshot({ path: OUT + '08-mobile-templates.png', fullPage: true });

console.log('errors', errors);
await browser.close();
