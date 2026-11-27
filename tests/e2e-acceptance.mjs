import { chromium } from 'playwright-core';
import fs from 'node:fs/promises';

const OUT = '/Users/oleg/.hermes/cache/scratch/studio-e2e';
await fs.mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const step = async (name) => { await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: name !== 'detail' }); console.log('shot', name); };

await page.goto('http://127.0.0.1:4123/#/', { waitUntil: 'networkidle' });
console.log('1 projects page:', await page.locator('h1').first().textContent());
await step('01-projects');

const brief = 'Нужен современный сайт магазина бытовой техники в Батуми. Каталог, поиск, фильтры, карточки, корзина, русский, английский и грузинский языки.';
await page.fill('input[name="name"]', 'Batumi Home — приёмка');
await page.fill('input[name="client"]', 'Тестовый клиент');
await page.fill('textarea[name="brief_text"]', brief);
await page.click('#new-project-form button[type="submit"]');
await page.waitForURL(/\/brief$/, { timeout: 15000 });
await page.waitForTimeout(800);
console.log('2 brief page:', await page.locator('.brief-summary').textContent());
await step('02-brief');

await page.click('#search-btn');
console.log('3 search started…');
await page.waitForURL(/\/templates$/, { timeout: 150000 });
await page.waitForTimeout(1500);
const count = await page.locator('.tcard').count();
console.log('4 templates:', count);
if (count < 5) throw new Error('Too few search results: ' + count);
await step('03-templates');

async function captureByName(name) {
  const card = page.locator('.tcard', { hasText: name }).first();
  await card.scrollIntoViewIfNeeded();
  const btn = card.locator('[data-capture]');
  if (await btn.count()) {
    console.log('capture', name);
    await btn.click();
    await page.waitForSelector('.tcard .tcard-media img', { timeout: 150000 });
    await page.waitForTimeout(1200);
  }
}
await captureByName('Hexashop');
await captureByName('Zay Shop');
await step('04-templates-with-shots');

// open Hexashop detail
const hexCard = page.locator('.tcard', { hasText: 'Hexashop' }).first();
await hexCard.locator('h3').click();
await page.waitForSelector('.modal h2');
await page.waitForTimeout(800);
console.log('5 detail:', await page.locator('.modal h2').textContent());
const dw = await page.locator('#detail-shot img').evaluate((i) => i.naturalWidth).catch(() => 0);
console.log('desktop natural width:', dw);
await step('05-detail-desktop');
await page.locator('[data-width="390"]').click();
await page.waitForTimeout(600);
const mw = await page.locator('#detail-shot img').evaluate((i) => i.naturalWidth).catch(() => 0);
console.log('mobile natural width:', mw);
await step('06-detail-mobile');
await page.locator('[data-close]').click();

// compare
const zay = page.locator('.tcard', { hasText: 'Zay Shop' }).first();
await hexCard.locator('[data-compare]').check();
await zay.locator('[data-compare]').check();
await page.waitForTimeout(300);
await page.click('#compare-selected');
await page.waitForURL(/\/compare$/, { timeout: 15000 });
await page.waitForTimeout(1200);
const cols = await page.locator('.compare-col').count();
console.log('6 compare columns:', cols);
if (cols < 2) throw new Error('Compare does not show two columns');
await step('07-compare');

// approve from compare detail
await page.locator('.compare-col', { hasText: 'Hexashop' }).first().locator('[data-cmp-detail]').first().click();
await page.waitForSelector('#open-approve');
await page.click('#open-approve');
await page.fill('#approve-notes', 'Приёмка: выбрано за структуру каталога и мобильную навигацию.');
await page.click('#confirm-approve');
await page.waitForURL(/\/lock$/, { timeout: 30000 });
await page.waitForTimeout(1200);
console.log('7 lock:', (await page.locator('.doc h1').textContent()).trim());
await step('08-lock');

// build
await page.click('#build-btn');
await page.waitForURL(/\/build$/, { timeout: 120000 });
await page.waitForTimeout(1500);
console.log('8 build head:', (await page.locator('.doc h1').first().textContent()).trim());
await step('09-build');

// review
await page.click('#review-btn');
await page.waitForSelector('.review-status', { timeout: 180000 });
await page.waitForTimeout(1200);
const verdict = (await page.locator('.review-status').textContent()).trim();
console.log('9 review:', verdict);
await step('10-review');

// persistence
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
const h1 = await page.locator('h1').first().textContent();
console.log('10 after reload:', h1);
const lockVisible = await page.locator('.review-status').count();
console.log('review persisted:', lockVisible > 0);
await step('11-reload');

console.log('errors:', errors.filter((e) => !/favicon/.test(e)));
await browser.close();
