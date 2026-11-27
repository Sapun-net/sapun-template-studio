import fsp from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { DATA_DIR, MEDIA_DIR, ensureDir, slugify } from './util.js';
import { prepareStaticPreview } from './static-preview.js';
import { saveScreenshots, setCandidateStatus, getCandidate } from './db.js';

const PRIVATE_HOST = /^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|169\.254\.|\[?::1\]?$|172\.(1[6-9]|2\d|3[0-1])\.)/i;

function isPrivateHost(hostname) {
  return PRIVATE_HOST.test(hostname);
}

async function blockPrivate(context, allowedOrigin) {
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (allowedOrigin && url.startsWith(allowedOrigin)) return route.continue();
    try {
      const u = new URL(url);
      if ((u.protocol === 'http:' || u.protocol === 'https:') && isPrivateHost(u.hostname)) return route.abort();
    } catch { /* data:, blob: */ }
    return route.continue();
  });
}

async function settle(page) {
  await page.waitForTimeout(1000);
  try {
    await page.evaluate(async () => {
      const step = 700;
      const max = Math.min(document.documentElement.scrollHeight, 7000);
      for (let y = 0; y < max; y += step) {
        window.scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 50));
      }
      window.scrollTo(0, 0);
    });
  } catch { /* page may navigate */ }
  await page.waitForTimeout(500);
}

function pageKeyFor(href, text) {
  const s = `${href} ${text}`.toLowerCase();
  if (/checkout|оформлен/.test(s)) return 'checkout';
  if (/cart|basket|корзин|კალათ/.test(s)) return 'cart';
  if (/product|item|товар|details|detail|პროდუქტ/.test(s)) return 'product';
  if (/shop|store|products|product-list|catalog|catalogue|collection|каталог|магазин|მაღაზია/.test(s)) return 'catalogue';
  if (/about|о нас|компани/.test(s)) return 'about';
  if (/contact|контакт|კონტაქტ/.test(s)) return 'contact';
  return null;
}

async function discoverLinks(page) {
  const links = await page.evaluate(() => [...document.querySelectorAll('a[href]')].slice(0, 300).map((a) => ({
    href: a.href,
    text: (a.textContent || '').trim().slice(0, 80),
  })));
  const current = page.url().replace(/#.*$/, '').replace(/\/$/, '');
  const out = {};
  for (const l of links) {
    if (!/^https?:/i.test(l.href)) continue;
    let u;
    try { u = new URL(l.href); } catch { continue; }
    if (u.origin !== new URL(page.url()).origin) continue;
    const href = u.toString().replace(/#.*$/, '');
    if (href.replace(/\/$/, '') === current) continue;
    const key = pageKeyFor(href, l.text);
    if (key && !out[key]) out[key] = href;
  }
  return out;
}

async function captureOne(page, url, width, outPath) {
  await page.setViewportSize({ width, height: width <= 500 ? 844 : 900 });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 50000 });
  await settle(page);
  let height = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0)).catch(() => 900);
  height = Math.max(900, Math.min(height, 6000));
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(350);
  await page.screenshot({ path: outPath, type: 'jpeg', quality: 80, fullPage: false, timeout: 30000 });
  return { width, height };
}

async function captureForCandidate(browser, candidate, { log = () => {}, forceStatic = false } = {}) {
  const key = slugify(`${candidate.source}-${candidate.source_key}`, 'candidate');
  const dir = ensureDir(path.join(MEDIA_DIR, key));
  const shots = [];
  let preview = null;
  const localPreview = String(candidate.raw?.local_preview_url || '').trim();
  let baseUrl = forceStatic ? '' : (localPreview || candidate.demo_url);
  let sourceNote = localPreview ? 'Проверенная локальная сборка (local preview)' : 'Живая демоверсия шаблона';

  if (!baseUrl) {
    log(`${candidate.name}: публичной демоверсии нет — пробую безопасную локальную статическую сборку`);
    try {
      preview = await prepareStaticPreview(candidate, { log });
      if (!preview.ok) {
        return {
          shots: [{ page: 'home', width: 1440, path: '', status: 'blocked', error: preview.error }, { page: 'home', width: 390, path: '', status: 'blocked', error: preview.error }],
          error: preview.error,
        };
      }
      baseUrl = preview.url;
      sourceNote = 'Локальная статическая сборка из закреплённого архива';
    } catch (err) {
      return {
        shots: [{ page: 'home', width: 1440, path: '', status: 'blocked', error: err.message }, { page: 'home', width: 390, path: '', status: 'blocked', error: err.message }],
        error: err.message,
      };
    }
  }

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    locale: 'en-US',
    timezoneId: 'Asia/Tbilisi',
    reducedMotion: 'reduce',
    colorScheme: 'light',
  });
  let allowedOrigin = preview?.url || null;
  if (!allowedOrigin && localPreview) {
    try { allowedOrigin = new URL(localPreview).origin; } catch { /* invalid stored preview */ }
  }
  await blockPrivate(context, allowedOrigin);
  const page = await context.newPage();

  try {
    for (const width of [1440, 390]) {
      try {
        log(`${candidate.name}: снимок home @ ${width}px (${sourceNote})`);
        const file = path.join(dir, `home-${width}.jpg`);
        await captureOne(page, baseUrl, width, file);
        shots.push({ page: 'home', width, path: path.relative(DATA_DIR, file), status: 'captured', error: '' });
      } catch (err) {
        shots.push({ page: 'home', width, path: '', status: 'error', error: err.message });
        log(`${candidate.name}: ошибка home @ ${width}px — ${err.message}`);
        continue;
      }

      if (width === 1440) {
        const found = await discoverLinks(page).catch(() => ({}));
        const wanted = [...new Set([...(candidate.pages || []), 'catalogue', 'product', 'cart'])].filter((p) => p !== 'home');
        const overrides = candidate.raw?.target_pages || {};
        const targets = [];
        for (const p of wanted) {
          const rawUrl = overrides[p] || found[p];
          if (!rawUrl) continue;
          try {
            targets.push({ page: p, url: new URL(rawUrl, baseUrl).toString() });
          } catch { /* invalid override */ }
          if (targets.length >= 3) break;
        }
        candidate._discovered = found;
        candidate._targets = targets;
        log(`${candidate.name}: найдено внутренних страниц — ${targets.map((t) => t.page).join(', ') || 'нет'}`);
      }

      for (const t of candidate._targets || []) {
        const file = path.join(dir, `${t.page}-${width}.jpg`);
        try {
          log(`${candidate.name}: снимок ${t.page} @ ${width}px`);
          await captureOne(page, t.url, width, file);
          shots.push({ page: t.page, width, path: path.relative(DATA_DIR, file), status: 'captured', error: '' });
        } catch (err) {
          shots.push({ page: t.page, width, path: '', status: 'error', error: err.message });
        }
        await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 40000 }).catch(() => {});
        await settle(page);
      }
    }

    const declared = (candidate.pages || []).filter((p) => p !== 'home');
    const capturedPages = new Set(shots.filter((s) => s.status === 'captured').map((s) => s.page));
    for (const p of declared) {
      if (!capturedPages.has(p)) {
        for (const width of [1440, 390]) {
          if (!shots.some((s) => s.page === p && s.width === width)) {
            shots.push({ page: p, width, path: '', status: 'not_captured', error: 'Страница заявлена в исходниках, но ссылка не найдена в демо' });
          }
        }
      }
    }
  } finally {
    await context.close().catch(() => {});
    if (preview?.close) await preview.close().catch(() => {});
  }
  return { shots, error: '' };
}

export async function captureCandidates(candidateIds, { log = () => {}, onProgress = () => {}, forceStatic = false } = {}) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-dev-shm-usage'] });
  const results = [];
  try {
    for (const cid of candidateIds) {
      const candidate = getCandidate(cid);
      if (!candidate) continue;
      const res = await captureForCandidate(browser, candidate, { log, forceStatic });
      saveScreenshots(cid, res.shots);
      const ok = res.shots.filter((s) => s.status === 'captured');
      const homeReady = ok.some((s) => s.page === 'home' && s.width === 1440) && ok.some((s) => s.page === 'home' && s.width === 390);
      if (homeReady) {
        setCandidateStatus(cid, 'VISUAL_VERIFIED');
      }
      results.push({ candidateId: cid, name: candidate.name, captured: ok.length, error: res.error || '' });
      onProgress({ candidateId: cid, name: candidate.name, captured: ok.length });
      log(`${candidate.name}: готово снимков ${ok.length}`);
    }
  } finally {
    await browser.close().catch(() => {});
  }
  return results;
}

export { captureForCandidate };
