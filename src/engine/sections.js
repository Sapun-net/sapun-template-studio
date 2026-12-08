import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { MEDIA_DIR, ensureDir, nowIso } from '../util.js';
import { listPatterns } from './layout/render.js';

/**
 * Слоты страницы и библиотечные композиции для них.
 *
 * Слот — это место на реальной странице, оформление которого задаёт компонент:
 * первый экран, вводный блок, финальный призыв. Для слота движок предлагает
 * варианты из библиотеки; выбранный вариант записывается в
 * `src/design-engine.plan.json` и читается компонентами сайта.
 */

/** Какие библиотечные композиции соответствуют какому слоту страницы. */
export const SLOTS = {
  hero: {
    pattern: 'hero',
    label: 'Первый экран',
    selector: 'main > section:first-of-type',
    variants: ['split', 'stacked'],
    find: (root) => {
      const section = root.querySelector('main > section:first-of-type');
      return section && section.querySelector('h1') ? section : null;
    },
    measure: (el) => ({
      heading: (el.querySelector('h1')?.textContent || '').replace(/\s+/g, ' ').trim(),
      body: (el.querySelector('p.ds-lead, p[class*="ds-lead"]')?.textContent || '').replace(/\s+/g, ' ').trim(),
    }),
  },
  intro: {
    pattern: 'section-intro',
    label: 'Вводный блок раздела',
    selector: '.section-intro-wide',
    variants: ['aside', 'below', 'centered'],
    find: (root) => root.querySelector('.section-intro-wide'),
    measure: (el) => ({
      heading: (el.querySelector('h2')?.textContent || '').replace(/\s+/g, ' ').trim(),
      body: (el.querySelector('p:last-of-type')?.textContent || '').replace(/\s+/g, ' ').trim(),
    }),
  },
  cta: {
    pattern: 'cta',
    label: 'Финальный призыв',
    selector: 'main > section:last-of-type',
    variants: ['split', 'centered'],
    find: (root) => {
      const sections = [...root.querySelectorAll('main > section')];
      const last = sections[sections.length - 1];
      return last && last.querySelector('h2') && last.querySelector('a[href]') ? last : null;
    },
    measure: (el) => ({
      heading: (el.querySelector('h2')?.textContent || '').replace(/\s+/g, ' ').trim(),
      body: (el.querySelector('p')?.textContent || '').replace(/\s+/g, ' ').trim(),
    }),
  },
};

export function planPath(repoPath) {
  return path.join(repoPath, 'src', 'design-engine.plan.json');
}

export function readPlan(repoPath) {
  const file = planPath(repoPath);
  if (!fs.existsSync(file)) return { version: 1, pages: {} };
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** Записать выбор композиции для слота, не трогая остальные страницы и слоты. */
export function writePlanValue({ repoPath, route, slot, variant }) {
  const plan = readPlan(repoPath);
  plan.pages = plan.pages || {};
  plan.pages[route] = plan.pages[route] || {};
  plan.pages[route][slot] = variant;
  fs.writeFileSync(planPath(repoPath), `${JSON.stringify(plan, null, 2)}\n`);
  return plan;
}

/** Библиотечные варианты слота с описанием, зачем каждый нужен. */
export function variantsForSlot(brandSlug, slotId, plan = {}) {
  const meta = SLOTS[slotId];
  if (!meta) return [];
  let manifest = null;
  try {
    manifest = listPatterns(brandSlug).find((p) => p.slug === meta.pattern)?.manifest || null;
  } catch { manifest = null; }
  return meta.variants.map((id) => {
    const v = (manifest?.variants || []).find((x) => x.id === id) || {};
    return {
      id,
      title: v.title || id,
      useWhen: v.use_when || '',
      measure: v.measure?.body || '',
      current: plan?.[slotId] === id,
    };
  });
}

/** Как выглядит применённый вариант — проверяется в браузере, а не по файлу. */
const VARIANT_TESTS = {
  intro: {
    aside: () => { const el = document.querySelector('.section-intro-wide'); return !!el && getComputedStyle(el).display === 'grid'; },
    below: () => { const el = document.querySelector('.section-intro-wide'); return !!el && getComputedStyle(el).display !== 'grid' && !el.className.includes('items-center'); },
    centered: () => { const el = document.querySelector('.section-intro-wide'); return !!el && (el.className.includes('items-center') || el.className.includes('text-center')); },
  },
  hero: {
    split: () => { const el = document.querySelector('main > section:first-of-type .container-shell'); return !!el && getComputedStyle(el).display === 'grid'; },
    stacked: () => { const el = document.querySelector('main > section:first-of-type .container-shell'); return !!el && getComputedStyle(el).display === 'flex'; },
  },
  cta: {
    split: () => {
      const list = [...document.querySelectorAll('main > section')];
      const el = list[list.length - 1]?.firstElementChild;
      return !!el && getComputedStyle(el).display === 'grid';
    },
    centered: () => {
      const list = [...document.querySelectorAll('main > section')];
      const el = list[list.length - 1]?.firstElementChild;
      return !!el && (el.className.includes('items-center') || el.className.includes('text-center'));
    },
  },
};

export async function scanSlots({ url, brand = 'sapun', route, plan }) {
  const defs = Object.entries(SLOTS).map(([id, meta]) => ({ id, ...meta }));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('main section', { timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(1200);
    // Функции find/measure не сериализуются — выполняем их в Node по разметке,
    // которую отдаёт браузер: список секций и их текст.
    const dom = await page.evaluate(() => ({
      hero: (() => {
        const s = document.querySelector('main > section:first-of-type');
        if (!s || !s.querySelector('h1')) return null;
        const v = s.querySelector('p.ds-lead');
        return { heading: (s.querySelector('h1')?.textContent || '').replace(/\s+/g, ' ').trim(), body: (v?.textContent || '').replace(/\s+/g, ' ').trim() };
      })(),
      intro: (() => {
        const el = document.querySelector('.section-intro-wide');
        if (!el) return null;
        return { heading: (el.querySelector('h2')?.textContent || '').replace(/\s+/g, ' ').trim(), body: (el.querySelector('p:last-of-type')?.textContent || '').replace(/\s+/g, ' ').trim() };
      })(),
      cta: (() => {
        const list = [...document.querySelectorAll('main > section')];
        const s = list[list.length - 1];
        if (!s || !s.querySelector('h2') || !s.querySelector('a[href]')) return null;
        return { heading: (s.querySelector('h2')?.textContent || '').replace(/\s+/g, ' ').trim(), body: (s.querySelector('p')?.textContent || '').replace(/\s+/g, ' ').trim() };
      })(),
    }));
    const slots = Object.keys(SLOTS).filter((id) => dom[id]).map((id) => ({
      id,
      label: SLOTS[id].label,
      selector: SLOTS[id].selector,
      ...dom[id],
      headingChars: dom[id].heading.length,
      bodyChars: dom[id].body.length,
      variants: variantsForSlot(brand, id, plan),
      current: plan?.[id] || '',
    }));
    return { route, url, slots, scannedAt: nowIso() };
  } finally {
    await browser.close().catch(() => {});
  }
}

/** Скриншот слота реального сайта — доказательство варианта для владельца. */
export async function captureSlot({ url, selector, name }) {
  const dir = ensureDir(path.join(MEDIA_DIR, 'sections'));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('main section', { timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(1400);
    await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important;}' });
    const el = await page.$(selector);
    if (!el) throw new Error(`Слот ${selector} не найден на странице`);
    const file = path.join(dir, `${name}.png`);
    await el.screenshot({ path: file, timeout: 30000 });
    return { file, url: `/media/sections/${name}.png` };
  } finally {
    await browser.close().catch(() => {});
  }
}

export async function waitForVariant({ url, slot, variant, timeoutMs = 60000 }) {
  const test = VARIANT_TESTS[slot]?.[variant];
  if (!test) throw new Error(`Неизвестный вариант ${slot}/${variant}`);
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const started = Date.now();
  try {
    while (Date.now() - started < timeoutMs) {
      try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForSelector('main section', { timeout: 15000 });
        const ok = await page.evaluate(`(${test.toString()})()`).catch(() => false);
        if (ok) return true;
      } catch { /* ещё собирается */ }
      await page.waitForTimeout(1500);
    }
    return false;
  } finally {
    await browser.close().catch(() => {});
  }
}
