import fsp from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { PNG } from 'pngjs';
import { DATA_DIR, MEDIA_DIR, ensureDir, nowIso } from './util.js';
import { serveDir } from './static-preview.js';

const SIGNATURE_JS = `(() => {
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y + window.scrollY), w: Math.round(b.width), h: Math.round(b.height) }; };
  const one = (sels) => { for (const s of sels) { const el = document.querySelector(s); if (el) return el; } return null; };
  const header = one(['header', '[role="banner"]', '#header', '.header', '.navbar', '.site-header']);
  const h1 = one(['h1', 'main h1', '.hero h1']);
  const footer = one(['footer', '[role="contentinfo"]', '#footer', '.footer', '.site-footer']);
  const main = one(['main', '#main', '.main', '#content', '.content']);
  const container = one(['.container', '.wrapper', 'main > div', '#wrapper > div', '.inner']);
  const sections = [...document.querySelectorAll('main > section, body > section, section')]
    .map(r).filter((x) => x && x.h > 120)
    .filter((x, i, arr) => arr.findIndex((y) => Math.abs(y.y - x.y) < 4 && Math.abs(y.h - x.h) < 4) === i);
  const cards = [...document.querySelectorAll('article, .card, [class*="card"], [class*="product"], [class*="item"]')]
    .map((el) => r(el)).filter((x) => x && x.w > 120 && x.w < 620 && x.h > 100 && x.h < 950)
    .filter((x, i, arr) => arr.findIndex((y) => Math.abs(y.w - x.w) < 4 && Math.abs(y.h - x.h) < 4) === i);
  const widths = cards.map((c) => c.w).sort((a,b)=>a-b);
  const med = widths.length ? widths[Math.floor(widths.length/2)] : 0;
  const cardCount = cards.filter((c) => Math.abs(c.w - med) <= 4).length;
  const nav = one(['nav', '[role="navigation"]', '.nav', '.menu']);
  const cs = h1 ? getComputedStyle(h1) : null;
  const body = getComputedStyle(document.body);
  const sectionHeights = sections.slice(0, 12).map((s) => s.h);
  const nearCards = cards.filter((c) => Math.abs(c.w - med) <= 4);
  const cardColumns = [...new Set(nearCards.map((c) => Math.round(c.x / 8)))].length;
  return {
    header: header ? r(header) : null,
    hero: sections[0] || null,
    h1: h1 ? { ...r(h1), fontSize: Math.round(parseFloat(cs.fontSize)), fontWeight: cs.fontWeight, fontFamily: cs.fontFamily.split(',')[0].replace(/["']/g,'').trim(), lineHeight: cs.lineHeight, textLength: (h1.textContent||'').trim().length } : null,
    footer: footer ? r(footer) : null,
    main: main ? r(main) : null,
    container: container ? r(container) : null,
    sectionCount: sections.length,
    sectionHeights,
    cardMedianWidth: med,
    cardCount: cardColumns,
    navLinks: nav ? nav.querySelectorAll('a').length : document.querySelectorAll('header a').length,
    bodyBg: body.backgroundColor,
    bodyFont: body.fontFamily.split(',')[0].replace(/["']/g,'').trim(),
    viewportWidth: window.innerWidth,
    pageHeight: document.documentElement.scrollHeight
  };
})()`;

async function capturePng(page, url, width, file, allowedOrigin) {
  await page.setViewportSize({ width, height: width <= 500 ? 844 : 1000 });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 50000 });
  await page.waitForTimeout(1200);
  await page.evaluate(async () => {
    const max = Math.min(document.documentElement.scrollHeight, 5000);
    for (let y = 0; y < max; y += 800) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 40)); }
    window.scrollTo(0, 0);
  }).catch(() => {});
  await page.waitForTimeout(400);
  const sig = await page.evaluate(SIGNATURE_JS).catch(() => null);
  await page.screenshot({ path: file, type: 'png', fullPage: false, timeout: 30000 });
  return { sig, url: page.url() };
}

function blockPrivate(context, allowedOrigin) {
  return context.route('**/*', (route) => {
    const url = route.request().url();
    if (allowedOrigin && url.startsWith(allowedOrigin)) return route.continue();
    try {
      const u = new URL(url);
      if ((u.protocol === 'http:' || u.protocol === 'https:') && /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0)/.test(u.hostname)) return route.abort();
    } catch { /* ignore */ }
    return route.continue();
  });
}

function diffPng(aPath, bPath) {
  const a = PNG.sync.read(readFileSync(aPath));
  const b = PNG.sync.read(readFileSync(bPath));
  const w = Math.min(a.width, b.width);
  const h = Math.min(a.height, b.height);
  const tile = 16;
  let tiles = 0;
  let diffTiles = 0;
  let sum = 0;
  let count = 0;
  for (let y = 0; y + tile <= h; y += tile) {
    for (let x = 0; x + tile <= w; x += tile) {
      let d = 0;
      let n = 0;
      for (let yy = y; yy < y + tile; yy += 4) {
        for (let xx = x; xx < x + tile; xx += 4) {
          const i = (yy * a.width + xx) * 4;
          const j = (yy * b.width + xx) * 4;
          const dv = (Math.abs(a.data[i] - b.data[j]) + Math.abs(a.data[i + 1] - b.data[j + 1]) + Math.abs(a.data[i + 2] - b.data[j + 2])) / 3;
          d += dv;
          n += 1;
        }
      }
      const mean = d / n;
      sum += mean;
      count += 1;
      tiles += 1;
      if (mean > 18) diffTiles += 1;
    }
  }
  return {
    width: w, height: h,
    mean_diff: Number((sum / Math.max(1, count)).toFixed(2)),
    tile_diff_pct: Number(((diffTiles / Math.max(1, tiles)) * 100).toFixed(1)),
    height_delta_pct: Number((Math.abs(a.height - b.height) / Math.max(1, a.height) * 100).toFixed(1)),
  };
}

function requireBuffer(file) {
  return readFileSync(file);
}

function cmp(metric, ref, impl, tolerance, unit = '') {
  const bad = (v) => v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v));
  if (bad(ref) && bad(impl)) {
    return { metric, reference: null, implemented: null, deviation: false, note: 'метрика отсутствует с обеих сторон' };
  }
  if (bad(ref) || bad(impl)) {
    return { metric, reference: ref ?? null, implemented: impl ?? null, deviation: true, note: 'значение отсутствует' };
  }
  const delta = Math.abs(ref - impl);
  const rel = ref === 0 ? (impl === 0 ? 0 : 1) : delta / ref;
  return {
    metric,
    reference: ref,
    implemented: impl,
    delta: Number(delta.toFixed(1)),
    delta_pct: Number((rel * 100).toFixed(1)),
    tolerance_pct: Math.round(tolerance * 100),
    deviation: rel > tolerance,
    unit,
  };
}

function compareSignatures(ref, impl) {
  if (!ref || !impl) return { status: 'BLOCKED', checks: [], note: 'Не удалось получить структурную подпись страницы' };
  const checks = [
    cmp('Высота шапки', ref.header?.h, impl.header?.h, 0.10, 'px'),
    cmp('Высота первого экрана', ref.hero?.h, impl.hero?.h, 0.15, 'px'),
    cmp('Размер H1', ref.h1?.fontSize, impl.h1?.fontSize, 0.12, 'px'),
    cmp('Вес H1', parseInt(ref.h1?.fontWeight, 10), parseInt(impl.h1?.fontWeight, 10), 0.25, ''),
    cmp('Количество секций', ref.sectionCount, impl.sectionCount, 0.20, ''),
    cmp('Ширина контейнера', ref.container?.w, impl.container?.w, 0.08, 'px'),
    cmp('Медианная ширина карточки', ref.cardMedianWidth, impl.cardMedianWidth, 0.12, 'px'),
    cmp('Количество карточек в ряду', ref.cardCount, impl.cardCount, 0.25, ''),
    cmp('Ссылок в навигации', ref.navLinks, impl.navLinks, 0.25, ''),
    cmp('Высота футера', ref.footer?.h, impl.footer?.h, 0.20, 'px'),
  ];
  const fontMismatch = ref.bodyFont && impl.bodyFont && ref.bodyFont.toLowerCase() !== impl.bodyFont.toLowerCase();
  if (fontMismatch) {
    checks.push({ metric: 'Основной шрифт', reference: ref.bodyFont, implemented: impl.bodyFont, deviation: true, note: 'семейство шрифта отличается' });
  }
  const dev = checks.filter((c) => c.deviation);
  return { status: dev.length ? 'DEVIATION' : 'MATCH', checks, deviations: dev, note: dev.length ? `${dev.length} структурных отклонений` : 'Композиционная система сохранена' };
}

export async function runFidelityReview({ project, selection, build, log = () => {} }) {
  const candidate = selection.candidate;
  const siteDir = build.meta?.site_dir;
  if (!siteDir) return { status: 'BLOCKED', error: 'В сборке нет site_dir', checks: [], captured_at: nowIso() };

  const served = await serveDir(siteDir);
  const outDir = ensureDir(path.join(MEDIA_DIR, 'reviews', build.id));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const result = { build_id: build.id, reference: candidate.demo_url, implemented: served.url, widths: {}, pixel: {}, checks: [], deviations: [], status: 'BLOCKED', captured_at: nowIso() };
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    await blockPrivate(context, served.url);
    const page = await context.newPage();

    for (const width of [1440, 390]) {
      let refShot = null;
      if (candidate.demo_url) {
        try {
          log(`Fidelity: снимок эталона @ ${width}px`);
          const refPath = path.join(outDir, `reference-home-${width}.png`);
          refShot = await capturePng(page, candidate.demo_url, width, refPath);
          refShot.path = refPath;
        } catch (err) {
          log(`Fidelity: эталон недоступен — ${err.message}`);
        }
      }
      const implPath = path.join(outDir, `implemented-home-${width}.png`);
      log(`Fidelity: снимок реализации @ ${width}px`);
      const implShot = await capturePng(page, served.url, width, implPath);
      implShot.path = implPath;

      if (!refShot) {
        result.widths[width] = { status: 'BLOCKED', note: 'Живой эталон недоступен. Используйте сохранённые снимки из утверждения вручную.' };
        continue;
      }
      const sig = compareSignatures(refShot.sig, implShot.sig);
      const diff = diffPng(refShot.path, implShot.path);
      result.widths[width] = { status: sig.status, checks: sig.checks, deviations: sig.deviations, pixel: diff, reference_url: refShot.url, implemented_url: implShot.url };
      result.checks.push(...sig.checks.map((c) => ({ ...c, width })));
      result.deviations.push(...sig.deviations.map((d) => ({ ...d, width })));
      result.pixel[width] = diff;
      log(`Fidelity @ ${width}px: ${sig.status} (${sig.note}); pixel diff ${diff.tile_diff_pct}%`);
    }

    const statuses = Object.values(result.widths).map((w) => w.status);
    if (statuses.includes('BLOCKED')) result.status = 'BLOCKED';
    else if (statuses.includes('DEVIATION')) result.status = 'DEVIATION';
    else result.status = 'MATCH';
    result.summary = result.status === 'MATCH'
      ? 'Композиционная система совпадает на desktop и mobile.'
      : result.status === 'DEVIATION'
        ? `Обнаружено ${result.deviations.length} отклонений. Проверьте конкретные метрики.`
        : 'Сверка невозможна: часть эталонов недоступна.';
    return result;
  } finally {
    await browser.close().catch(() => {});
    await new Promise((r) => served.server.close(r));
  }
}
