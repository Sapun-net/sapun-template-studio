import { chromium } from 'playwright-core';
import fsp from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

const BASE = process.env.STUDIO_URL || 'http://127.0.0.1:4123';
const PROJECT = 'prj_fef7eec2676abc7a';
const IDS = 'cnd_a2d8b8e823b1743f,cnd_73ef9e45a5ed9976,cnd_617b0d9735fe4728';
const URL = `${BASE}/#/p/${PROJECT}/compare?compare=${IDS}`;
const OUT = 'docs/pilot';
await fsp.mkdir(OUT, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const errors = [];

async function overviewShot(page, file) {
  await page.waitForSelector('.compare-card');
  await page.waitForTimeout(400);
  const cards = await page.locator('.compare-card').count();
  assert.equal(cards, 3, 'на обзоре должно быть три карточки');
  const images = await page.locator('.compare-card-media img').evaluateAll((els) => els.map((i) => ({ w: i.naturalWidth, complete: i.complete })));
  assert.ok(images.length === 3 && images.every((i) => i.complete && i.w > 0), 'все обзорные превью должны загрузиться');
  await page.screenshot({ path: path.join(OUT, file), fullPage: false });
  return images;
}

async function waitViewerImage(page) {
  await page.waitForFunction(() => {
    const i = document.querySelector('.viewer-img');
    return i && i.complete && i.naturalWidth > 0 && i.getBoundingClientRect().width > 0;
  });
  await page.waitForTimeout(250);
}

async function main() {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'ru-RU' });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(URL, { waitUntil: 'networkidle', timeout: 60000 });
  await overviewShot(page, 'viewer-01-overview.png');

  await page.locator('[data-cmp-global-page="catalogue"]').click();
  await page.waitForTimeout(350);
  const catalogueCards = await page.locator('.compare-card-media img').evaluateAll((els) => els.map((i) => ({ alt: i.alt, natural: i.naturalWidth })));
  assert.equal(catalogueCards.length, 3, 'переключение страницы должно обновить все три карточки');
  assert.ok(catalogueCards.every((i) => /Каталог/.test(i.alt)), 'все три карточки должны показывать каталог');
  await page.locator('[data-cmp-global-width="390"]').click();
  await page.waitForTimeout(350);
  const mobileCards = await page.locator('.compare-card-media img').evaluateAll((els) => els.map((i) => i.naturalWidth));
  assert.ok(mobileCards.every((w) => w === 390), 'Mobile 390 должен примениться ко всем трём карточкам');
  await page.locator('[data-cmp-global-page="home"]').click();
  await page.locator('[data-cmp-global-width="1440"]').click();
  await page.waitForTimeout(350);

  await page.locator('.compare-card-actions [data-viewer-open]').first().click();
  await page.waitForSelector('.viewer');
  assert.equal(await page.locator('.viewer').evaluate((el) => Math.round(el.getBoundingClientRect().width)), 1440);
  assert.equal(await page.locator('.viewer-head h2').innerText(), 'Ember — thefrontkit starter');
  assert.equal(await page.locator('[data-viewer-page].is-active').innerText(), 'Главная');
  assert.equal(await page.locator('[data-viewer-width].is-active').innerText(), 'Desktop 1440');
  assert.equal(await page.locator('[data-viewer-zoom].is-active').innerText(), 'По ширине');

  await page.locator('[data-viewer-zoom="actual"]').click();
  await page.waitForTimeout(250);
  const actual = await page.locator('.viewer-img').evaluate((i) => ({ w: i.getBoundingClientRect().width, natural: i.naturalWidth, h: i.getBoundingClientRect().height }));
  assert.equal(actual.w, 1440, '100% должен показывать 1440 CSS px');
  assert.equal(actual.natural, 1440);
  const stage = await page.locator('.viewer-stage').evaluate((s) => ({ sh: s.scrollHeight, ch: s.clientHeight }));
  assert.ok(stage.sh > stage.ch, 'длинная страница должна прокручиваться');
  await waitViewerImage(page);
  await page.screenshot({ path: path.join(OUT, 'viewer-02-ember-100.png') });

  await page.locator('[data-viewer-page="catalogue"]').click();
  assert.equal(await page.locator('[data-viewer-page].is-active').innerText(), 'Каталог');
  assert.equal(await page.locator('[data-viewer-zoom].is-active').innerText(), '100%', 'масштаб сохраняется при смене страницы');
  await page.locator('[data-viewer-next]').click();
  assert.equal(await page.locator('.viewer-head h2').innerText(), 'Acme — enterprise commerce');
  assert.equal(await page.locator('[data-viewer-page].is-active').innerText(), 'Каталог', 'страница сохраняется при смене шаблона');
  await waitViewerImage(page);
  await page.screenshot({ path: path.join(OUT, 'viewer-03-acme-catalogue.png') });

  await page.locator('[data-viewer-next]').click();
  assert.equal(await page.locator('.viewer-head h2').innerText(), 'GoCart — gadget store');
  await page.locator('[data-viewer-page="home"]').click();
  await page.locator('[data-viewer-width="390"]').click();
  await page.waitForTimeout(250);
  const mobile = await page.locator('.viewer-img').evaluate((i) => ({ w: i.getBoundingClientRect().width, natural: i.naturalWidth }));
  assert.equal(mobile.w, 390, 'mobile-снимок должен быть 390 CSS px');
  assert.equal(mobile.natural, 390);
  await waitViewerImage(page);
  await page.screenshot({ path: path.join(OUT, 'viewer-04-gocart-mobile.png') });

  await page.locator('[data-viewer-close]').click();
  await page.waitForSelector('.compare-card');
  assert.equal(await page.locator('.viewer').count(), 0, 'просмотрщик должен закрыться');
  assert.equal(await page.locator('[data-cmp-global-page].is-active').innerText(), 'Главная');
  assert.equal(await page.locator('[data-cmp-global-width].is-active').innerText(), 'Mobile 390');

  await page.locator('.compare-card-media').first().click();
  await page.waitForSelector('.viewer');
  assert.equal(await page.locator('.viewer-head h2').innerText(), 'Ember — thefrontkit starter', 'клик по превью открывает просмотрщик');
  await page.locator('[data-viewer-close]').click();
  await page.waitForSelector('.compare-card');
  await ctx.close();

  const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'ru-RU' });
  const mp = await mobileCtx.newPage();
  mp.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await mp.goto(URL, { waitUntil: 'networkidle', timeout: 60000 });
  await mp.waitForSelector('.compare-card');
  await mp.locator('[data-cmp-global-width="390"]').click();
  await mp.locator('.compare-card-actions [data-viewer-open]').last().click();
  await mp.waitForSelector('.viewer');
  await mp.waitForFunction(() => { const i = document.querySelector('.viewer-img'); return i && i.complete && i.naturalWidth > 0; });
  await mp.waitForTimeout(200);
  assert.equal(await mp.locator('.viewer-head h2').innerText(), 'GoCart — gadget store');
  assert.equal(await mp.locator('.viewer').evaluate((el) => Math.round(el.getBoundingClientRect().width)), 390);
  const mobileViewer = await mp.locator('.viewer-img').evaluate((i) => ({ w: i.getBoundingClientRect().width, natural: i.naturalWidth }));
  assert.equal(mobileViewer.w, 390);
  assert.equal(mobileViewer.natural, 390);
  const overflow = await mp.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth }));
  assert.ok(overflow.sw <= overflow.iw, 'на 390 не должно быть горизонтального переполнения страницы');
  await mp.screenshot({ path: path.join(OUT, 'viewer-05-gocart-mobile-browser.png') });
  await mobileCtx.close();

  assert.equal(errors.length, 0, `console errors: ${errors.join(' | ')}`);
  console.log('PASS: overview 3 cards, Ember 100% 1440, vertical scroll, Acme catalogue, GoCart 390, close returns to compare.');
}

try {
  await main();
} finally {
  await browser.close();
}
