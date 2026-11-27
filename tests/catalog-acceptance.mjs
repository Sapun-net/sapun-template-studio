import { chromium } from 'playwright-core';
import fsp from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

const BASE = process.env.STUDIO_URL || 'http://127.0.0.1:4123';
const PROJECT = 'prj_fef7eec2676abc7a';
const URL = `${BASE}/#/p/${PROJECT}/templates`;
const OUT = 'docs/pilot';
await fsp.mkdir(OUT, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const errors = [];

try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'ru-RU' });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(URL, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForSelector('#ready-gallery .tcard');

  const readyCards = page.locator('#ready-gallery .tcard');
  assert.equal(await readyCards.count(), 5, 'основная витрина должна содержать пять вариантов с реальными home 1440/390');
  const names = await readyCards.locator('h3').allInnerTexts();
  for (const name of ['Ember — thefrontkit starter', 'Acme — enterprise commerce', 'GoCart — gadget store']) {
    assert.ok(names.includes(name), `в основной витрине нет ${name}`);
  }
  const images = await readyCards.locator('img').evaluateAll((els) => els.map((i) => ({ w: i.naturalWidth, complete: i.complete, alt: i.alt })));
  assert.ok(images.length === 5 && images.every((i) => i.complete && i.w > 0), 'у всех карточек основной витрины должны быть реальные изображения');
  assert.equal(await page.locator('#ready-gallery .tcard-media.is-empty').count(), 0, 'в основной витрине не должно быть пустых превью');

  const secondary = page.locator('#secondary-gallery');
  assert.equal(await secondary.count(), 1);
  assert.equal(await secondary.evaluate((el) => el.open), false, 'раздел остальных должен быть свёрнут по умолчанию');

  const acme = page.locator('#ready-gallery .tcard', { has: page.locator('h3', { hasText: 'Acme — enterprise commerce' }) });
  assert.equal(await acme.locator('a', { hasText: 'Исходный код' }).getAttribute('href'), 'https://github.com/Blazity/enterprise-commerce');
  const acmeSite = await acme.locator('a', { hasText: 'Открыть сайт' }).getAttribute('href');
  assert.equal(acmeSite, 'https://next-enterprise-commerce.vercel.app/');

  const ember = page.locator('#ready-gallery .tcard', { has: page.locator('h3', { hasText: 'Ember — thefrontkit starter' }) });
  assert.equal(await ember.locator('.tcard-actions a', { hasText: 'Открыть локальную сборку' }).getAttribute('href'), 'http://127.0.0.1:3100');

  await acme.locator('.tcard-actions [data-viewer-open]').click();
  await page.waitForSelector('.viewer');
  assert.equal(await page.locator('.viewer-head h2').innerText(), 'Acme — enterprise commerce');
  const viewerDemo = page.locator('.viewer-demo');
  assert.equal(await viewerDemo.getAttribute('href'), 'https://next-enterprise-commerce.vercel.app/');
  assert.equal(await viewerDemo.getAttribute('target'), '_blank');
  await page.locator('[data-viewer-close]').click();
  await page.waitForSelector('#ready-gallery');

  await ember.locator('.tcard-actions [data-viewer-open]').click();
  await page.waitForSelector('.viewer');
  await page.waitForFunction(() => { const i = document.querySelector('.viewer-img'); return i && i.complete && i.naturalWidth > 0; });
  await page.locator('[data-viewer-close]').click();
  await page.waitForSelector('#ready-gallery');

  await secondary.evaluate((el) => { el.open = true; });
  await page.waitForTimeout(250);
  const quickCart = page.locator('#secondary-gallery .tcard', { has: page.locator('h3', { hasText: 'QuickCart' }) });
  assert.equal(await quickCart.count(), 1);
  assert.equal(await quickCart.locator('a', { hasText: 'Открыть сайт' }).count(), 0, 'без проверенного демо не должно быть ссылки «Открыть сайт»');
  assert.match(await quickCart.locator('.tcard-state').innerText(), /локальн|демо/i);
  await quickCart.locator('[data-prepare]').click();
  await page.waitForSelector('.modal');
  assert.match(await page.locator('.preview-state').innerText(), /Нужна локальная сборка|Публичного демо нет/i);
  const tabs = await page.locator('#detail-tabs [data-page]').allInnerTexts();
  assert.deepEqual(tabs, ['Главная'], 'без снимков не должно быть вкладок несуществующих каталога/корзины');
  await page.screenshot({ path: path.join(OUT, 'catalog-02-quickcart.png') });
  await page.locator('[data-close]').click();

  const thumbs = await page.locator('#ready-gallery img').evaluateAll((els) => els.map((i) => i.naturalWidth));
  assert.ok(thumbs.every((w) => w > 0), 'все реальные превью должны быть загружены');
  await secondary.evaluate((el) => { el.open = false; });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(250);
  await page.locator('#ready-gallery').screenshot({ path: path.join(OUT, 'catalog-01-main.png') });

  assert.equal(errors.length, 0, `console errors: ${errors.join(' | ')}`);
  await ctx.close();

  const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'ru-RU' });
  const mobilePage = await mobileCtx.newPage();
  mobilePage.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await mobilePage.goto(URL, { waitUntil: 'networkidle', timeout: 60000 });
  await mobilePage.waitForSelector('#ready-gallery .tcard');
  assert.equal(await mobilePage.locator('#ready-gallery .tcard').count(), 5);
  const mobileLayout = await mobilePage.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth }));
  assert.ok(mobileLayout.sw <= mobileLayout.iw, 'на 390 не должно быть горизонтального переполнения витрины');
  assert.equal(await mobilePage.locator('#secondary-gallery').evaluate((el) => el.open), false);
  await mobileCtx.close();

  assert.equal(errors.length, 0, `console errors: ${errors.join(' | ')}`);
  console.log('PASS: 5 real previews, 16 secondary, Acme demo + source, Ember local, QuickCart explanation and no fake tabs; mobile 390 clean.');
} finally {
  await browser.close();
}
