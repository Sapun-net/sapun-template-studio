import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';

const STUDIO = process.env.STUDIO_URL || 'http://127.0.0.1:4123';
const PROJECT = 'prj_fef7eec2676abc7a';
const BUILD = 'bld_e1820234517845c8';
const OUT = path.join(process.cwd(), 'docs/pilot');
await fsp.mkdir(OUT, { recursive: true });

async function post(pathname, body = {}) {
  const res = await fetch(`${STUDIO}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

async function waitForRuntime(page, status, timeout = 180000) {
  await page.waitForFunction((wanted) => {
    const panel = document.querySelector('#runtime-panel');
    return panel && panel.innerText.toLowerCase().includes(wanted.toLowerCase());
  }, status, { timeout });
}

await post(`/api/projects/${PROJECT}/runtime/stop`, { buildId: BUILD });

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'ru-RU' });
await context.clearCookies();
const studio = await context.newPage();
const errors = [];
studio.on('pageerror', (e) => errors.push(`studio: ${e.message}`));
studio.on('console', (m) => { if (m.type() === 'error') errors.push(`studio console: ${m.text()}`); });

try {
  await studio.goto(`${STUDIO}/#/p/${PROJECT}/build`, { waitUntil: 'networkidle', timeout: 60000 });
  await studio.waitForSelector('#runtime-panel .runtime-hero', { timeout: 30000 });
  await studio.screenshot({ path: path.join(OUT, 'runtime-01-studio-ready.png') });

  await studio.click('#runtime-start');
  if (await studio.locator('#runtime-consent-run').count()) {
    await studio.screenshot({ path: path.join(OUT, 'runtime-02-consent.png') });
    await studio.click('#runtime-consent-run');
  }
  await waitForRuntime(studio, 'Работает');
  const firstUrl = await studio.locator('#runtime-open').getAttribute('href');
  assert.ok(firstUrl && firstUrl.startsWith('http://127.0.0.1:'), 'runtime URL');
  await studio.screenshot({ path: path.join(OUT, 'runtime-03-studio-running.png') });

  const site = await context.newPage();
  site.on('pageerror', (e) => errors.push(`site: ${e.message}`));
  site.on('console', (m) => { if (m.type() === 'error') errors.push(`site console: ${m.text()}`); });
  await site.goto(firstUrl, { waitUntil: 'networkidle', timeout: 90000 });
  assert.match(await site.locator('h1').first().innerText(), /телевизор|холодильник|стиральная|аэрогриль/i);
  await site.screenshot({ path: path.join(OUT, 'runtime-04-home-1440.png'), fullPage: false });

  await site.goto(`${firstUrl}products`, { waitUntil: 'networkidle', timeout: 90000 });
  assert.ok(await site.locator('.row .col-12.sm\\:col-6, .row .col-6').count() > 3, 'catalogue cards');
  await site.screenshot({ path: path.join(OUT, 'runtime-05-catalogue-1440.png') });

  await site.goto(`${firstUrl}products?c=tv`, { waitUntil: 'networkidle', timeout: 90000 });
  assert.ok((await site.locator('body').innerText()).includes('Телевизоры'));

  await site.goto(`${firstUrl}products/tv-2`, { waitUntil: 'networkidle', timeout: 90000 });
  await site.getByRole('button', { name: /Уточнить наличие/ }).click();
  await site.getByRole('button', { name: /Показать демо-запрос/ }).click();
  assert.match(await site.locator('body').innerText(), /Демо-запрос показан/);
  await site.screenshot({ path: path.join(OUT, 'runtime-06-product-reserve.png') });

  await site.getByRole('button', { name: 'Add to cart' }).first().click();
  await site.waitForTimeout(900);
  if (!(await site.locator('[aria-label="Close cart"]').isVisible().catch(() => false))) {
    await site.locator('[aria-label="Open cart"]').click({ force: true });
    await site.waitForTimeout(300);
  }
  assert.ok(await site.locator('[aria-label="Close cart"]').isVisible(), 'cart drawer is visible');
  assert.match(await site.locator('body').innerText(), /TV|Телевизор/);
  await site.screenshot({ path: path.join(OUT, 'runtime-07-cart.png') });
  await site.locator('[aria-label="Close cart"]').click();
  await site.waitForTimeout(300);

  // Language switch must change localized catalogue content, not only the label.
  await site.getByRole('button', { name: 'EN', exact: true }).click();
  await site.waitForLoadState('networkidle');
  await site.waitForTimeout(500);
  assert.equal(await site.evaluate(() => document.documentElement.lang), 'en');
  assert.match(await site.locator('h1').first().innerText(), /TV|Side-by-side|washing/i);

  await site.setViewportSize({ width: 390, height: 844 });
  await site.goto(firstUrl, { waitUntil: 'networkidle', timeout: 90000 });
  const overflow = await site.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  assert.equal(overflow, false, 'mobile horizontal overflow');
  await site.screenshot({ path: path.join(OUT, 'runtime-08-home-390.png'), fullPage: false });

  await studio.bringToFront();
  await studio.click('#runtime-stop');
  await waitForRuntime(studio, 'Остановлен');
  let refused = false;
  try {
    await site.goto(firstUrl, { waitUntil: 'domcontentloaded', timeout: 5000 });
  } catch {
    refused = true;
  }
  assert.equal(refused, true, 'site should be stopped');
  await studio.screenshot({ path: path.join(OUT, 'runtime-09-stopped.png') });

  await studio.click('#runtime-start');
  await waitForRuntime(studio, 'Работает');
  const secondUrl = await studio.locator('#runtime-open').getAttribute('href');
  assert.ok(secondUrl && secondUrl.startsWith('http://127.0.0.1:'), 'restarted URL');
  await studio.screenshot({ path: path.join(OUT, 'runtime-10-restarted.png') });

  assert.equal(errors.filter((e) => !/favicon/i.test(e)).length, 0, errors.join(' | '));
  console.log(`PASS: one-click start, ${firstUrl}, catalogue/search/product/reserve/cart/mobile/language, stop and restart ${secondUrl}.`);
} finally {
  await browser.close();
}
