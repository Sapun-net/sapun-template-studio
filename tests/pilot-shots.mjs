import { chromium } from 'playwright-core';
import fsp from 'node:fs/promises';
import path from 'node:path';

const BASE = process.env.STUDIO_URL || 'http://127.0.0.1:4123';
const PROJECT = process.env.STUDIO_PROJECT || 'prj_fef7eec2676abc7a';
const IDS = (process.env.STUDIO_IDS || 'cnd_a2d8b8e823b1743f,cnd_73ef9e45a5ed9976,cnd_617b0d9735fe4728').split(',');
const OUT = process.env.STUDIO_OUT || 'docs/pilot';
await fsp.mkdir(OUT, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1200 }, deviceScaleFactor: 1, locale: 'ru-RU' });
const page = await ctx.newPage();

await page.goto(`${BASE}/#/p/${PROJECT}/templates`, { waitUntil: 'networkidle', timeout: 60000 });
await page.waitForSelector('.tcard', { timeout: 20000 });
await page.waitForTimeout(800);
await page.screenshot({ path: path.join(OUT, '01-project.png'), fullPage: false });

const compare = `${BASE}/#/p/${PROJECT}/compare?compare=${IDS.join(',')}`;
await page.goto(compare, { waitUntil: 'networkidle', timeout: 60000 });
await page.waitForSelector('.compare-grid img', { timeout: 20000 });
await page.waitForTimeout(800);
await page.screenshot({ path: path.join(OUT, '02-compare.png'), fullPage: true });

const names = ['03-ember-detail', '04-acme-detail', '05-gocart-detail'];
for (let i = 0; i < IDS.length; i += 1) {
  await page.goto(compare, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForSelector(`[data-cmp-detail="${IDS[i]}"]`, { timeout: 20000 });
  await page.click(`[data-cmp-detail="${IDS[i]}"]`);
  await page.waitForSelector('.modal', { timeout: 10000 });
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(OUT, `${names[i]}.png`), fullPage: false });
  await page.click('[data-close]').catch(() => {});
  await page.waitForTimeout(300);
}

const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, locale: 'ru-RU' });
const mp = await mobile.newPage();
await mp.goto(compare, { waitUntil: 'networkidle', timeout: 60000 });
await mp.waitForSelector('.compare-grid img', { timeout: 20000 });
await mp.waitForTimeout(700);
await mp.screenshot({ path: path.join(OUT, '06-compare-mobile.png'), fullPage: true });
await mobile.close();
await ctx.close();
await browser.close();
console.log('pilot screenshots written to', OUT);
