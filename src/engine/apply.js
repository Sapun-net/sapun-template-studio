import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { listPatterns } from './layout/render.js';

/**
 * Применение композиции к действующей странице.
 *
 * Принцип: по умолчанию не менять ничего. Правка предлагается только там, где
 * измерение показывает реальный дефект чтения, и принимается только если она
 * не добавляет переносов и улучшает заполнение строки. Универсальной меры нет:
 * ширина каждой строки выбирается по её содержанию и доступной ширине родителя.
 */

/** Шкала мер библиотеки — ориентир, а не обязательное ограничение. */
export function libraryMeasures(brandSlug) {
  const values = new Set();
  for (const pattern of listPatterns(brandSlug)) {
    for (const variant of pattern.manifest.variants || []) {
      const raw = variant.measure?.body;
      if (raw) values.add(parseFloat(raw));
    }
  }
  if (!values.size) values.add(34);
  return [...values].sort((a, b) => a - b);
}

const collectBlocksInPage = () => {
  const px = (n) => Math.round(n * 10) / 10;
  function cssPath(el) {
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
      let part = cur.tagName.toLowerCase();
      const parent = cur.parentElement;
      if (parent) {
        const same = [...parent.children].filter((c) => c.tagName === cur.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(cur) + 1})`;
      }
      parts.unshift(part);
      if (cur === document.body) break;
      cur = parent;
    }
    return parts.join(' > ');
  }
  const utility = (c) => /^(mt-|mb-|ml-|mr-|text-|max-w-|min-w-|w-|h-|flex|grid|gap-|leading-|whitespace-|tracking-|rounded-|border|px-|py-|pt-|pb-|sm:|md:|lg:|xl:)/.test(c);
  function stableSelector(el) {
    for (const cls of el.classList) {
      if (utility(cls)) continue;
      const cand = `.${CSS.escape(cls)}`;
      if (document.querySelectorAll(cand).length === 1) return cand;
    }
    const parent = el.parentElement;
    if (parent) {
      for (const cls of parent.classList) {
        if (utility(cls)) continue;
        const cand = `.${CSS.escape(cls)} > ${el.tagName.toLowerCase()}:last-child`;
        if (document.querySelectorAll(cand).length === 1) return cand;
        const cand2 = `.${CSS.escape(cls)} > ${el.tagName.toLowerCase()}`;
        if (document.querySelectorAll(cand2).length === 1) return cand2;
      }
    }
    return cssPath(el);
  }
  function lineBoxes(el) {
    const words = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeValue && n.nodeValue.trim().length ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
    });
    let node;
    while ((node = walker.nextNode())) {
      const re = /\S+/g;
      let m;
      while ((m = re.exec(node.nodeValue))) {
        const range = document.createRange();
        try { range.setStart(node, m.index); range.setEnd(node, m.index + m[0].length); } catch { continue; }
        const r = range.getBoundingClientRect();
        if (r.width < 0.5 || r.height < 1) continue;
        words.push({ top: r.top + window.scrollY, left: r.left, right: r.right });
      }
    }
    if (!words.length) return [];
    words.sort((a, b) => a.top - b.top || a.left - b.left);
    const lines = [];
    for (const w of words) {
      let line = lines.find((l) => Math.abs(l.top - w.top) <= 3);
      if (!line) { line = { top: w.top, left: w.left, right: w.right, n: 0 }; lines.push(line); }
      line.left = Math.min(line.left, w.left);
      line.right = Math.max(line.right, w.right);
      line.n += 1;
    }
    return lines.map((l) => ({ width: px(l.right - l.left), words: l.n }));
  }

  const role = (el) => {
    if (el.closest('.section-intro-wide')) return 'intro';
    if (el.matches('.ds-lead')) return 'lead';
    if (el.closest('article')) return 'card';
    const section = el.closest('main > section');
    const all = [...document.querySelectorAll('main > section')];
    if (section && all.indexOf(section) === all.length - 1) return 'cta';
    return 'body';
  };

  const blocks = [];
  const seen = new Set();
  for (const el of document.querySelectorAll('main p')) {
    if (el.closest('header, footer, nav')) continue;
    if (el.closest('[aria-hidden="true"]')) continue;
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (text.length < 90) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const r = el.getBoundingClientRect();
    if (r.width < 200) continue;
    const sel = stableSelector(el);
    if (seen.has(sel)) continue;
    seen.add(sel);
    const index = blocks.length;
    el.setAttribute('data-de-block', String(index));
    const lines = lineBoxes(el);
    const parent = el.parentElement;
    const pcs = parent ? getComputedStyle(parent) : null;
    const parentInner = parent
      ? px(parent.getBoundingClientRect().width - (pcs ? parseFloat(pcs.paddingLeft) + parseFloat(pcs.paddingRight) : 0))
      : r.width;
    const maxLine = lines.length ? Math.max(...lines.map((l) => l.width)) : 0;
    const lastLine = lines.length ? lines[lines.length - 1].width : 0;
    blocks.push({
      index,
      selector: sel,
      role: role(el),
      chars: text.length,
      fontPx: parseFloat(cs.fontSize),
      width: px(r.width),
      parentInner,
      slack: px(Math.max(0, parentInner - r.width)),
      lines: lines.length,
      maxLine,
      lastLine,
      charsPerLine: lines.length ? Math.round(text.length / lines.length) : 0,
      lastRatio: maxLine ? px(lastLine / maxLine) : 0,
    });
  }
  return blocks;
};

const setBlockWidth = ({ index, px }) => {
  const el = document.querySelector(`[data-de-block="${index}"]`);
  if (!el) return false;
  el.style.maxWidth = `${px}px`;
  return true;
};

const resetBlockWidth = ({ index }) => {
  const el = document.querySelector(`[data-de-block="${index}"]`);
  if (el) el.style.maxWidth = '';
};

const readBlock = ({ index }) => {
  const el = document.querySelector(`[data-de-block="${index}"]`);
  if (!el) return null;
  const r1 = (n) => Math.round(n * 10) / 10;
  const r = el.getBoundingClientRect();
  const words = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.nodeValue && n.nodeValue.trim().length ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
  });
  let node;
  while ((node = walker.nextNode())) {
    const re = /\S+/g; let m;
    while ((m = re.exec(node.nodeValue))) {
      const range = document.createRange();
      try { range.setStart(node, m.index); range.setEnd(node, m.index + m[0].length); } catch { continue; }
      const b = range.getBoundingClientRect();
      if (b.width < 0.5) continue;
      words.push({ top: b.top + window.scrollY, left: b.left, right: b.right });
    }
  }
  words.sort((a, b) => a.top - b.top || a.left - b.left);
  const lines = [];
  for (const w of words) {
    let line = lines.find((l) => Math.abs(l.top - w.top) <= 3);
    if (!line) { line = { top: w.top, left: w.left, right: w.right, n: 0 }; lines.push(line); }
    line.left = Math.min(line.left, w.left);
    line.right = Math.max(line.right, w.right);
    line.n += 1;
  }
  const widths = lines.map((l) => r1(l.right - l.left));
  const maxLine = widths.length ? Math.max(...widths) : 0;
  const lastLine = widths.length ? widths[widths.length - 1] : 0;
  const chars = el.textContent.trim().length;
  return {
    width: r1(r.width),
    lines: lines.length,
    maxLine,
    lastLine,
    charsPerLine: lines.length ? Math.round(chars / lines.length) : 0,
    lastRatio: maxLine ? r1(lastLine / maxLine) : 0,
  };
};

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

/**
 * Оценка раскладки блока. Штрафует:
 *  - слишком длинную строку (больше 85 знаков — читать тяжело),
 *  - лишние переносы (каждая строка стоит 2 балла),
 *  - «сироту» — последнюю строку короче 25%,
 *  - сужение блока (вмешательство должно быть оправдано).
 */
export function layoutScore({ charsPerLine = 0, lines = 0, lastRatio = 0, width = 0 }, { currentWidth = width, maxChars = 85 } = {}) {
  // Слишком длинная строка больше не «исправляется» сужением: единственный
  // допустимый ход — расширение блока, если у него есть свободное место.
  const longLine = Math.max(0, charsPerLine - maxChars) * 0;
  const orphan = lines > 1 && lastRatio < 0.25 ? 5 : 0;
  const extraBreaks = lines * 2;
  const narrowed = width < currentWidth - 6 ? 1.5 : 0;
  return Math.round((longLine + orphan + extraBreaks + narrowed) * 100) / 100;
}

/**
 * Решение по блоку. Возвращает либо `{ action: 'keep' }`, либо новую ширину.
 * Правила:
 *  1. Не ухудшать: число строк не может вырасти больше чем на одну,
 *     и только если это исправляет слишком длинную строку.
 *  2. Не сужать блок без дефекта.
 *  3. Приёмка только при выигрыше не меньше 2 баллов.
 */
export function decideWidth({ current, candidates, maxChars = 85 }) {
  const currentScore = layoutScore(current, { currentWidth: current.width, maxChars });
  const evaluated = candidates
    .map((c) => ({ ...c, score: layoutScore(c, { currentWidth: current.width, maxChars }) }))
    .map((c) => ({ ...c, gain: Math.round((currentScore - c.score) * 100) / 100 }));

  const allowedExtraLines = 0;
  const accepted = evaluated
    .filter((c) => c.gain >= 2)
    .filter((c) => c.lines <= current.lines + allowedExtraLines)
    .filter((c) => Math.abs(c.width - current.width) >= 12)
    .filter((c) => c.charsPerLine <= maxChars)
    .sort((a, b) => b.gain - a.gain || Math.abs(a.width - current.width) - Math.abs(b.width - current.width));

  const best = accepted[0];
  if (!best) return { action: 'keep', currentScore, evaluated };
  return {
    action: 'resize',
    width: best.width,
    gain: best.gain,
    score: best.score,
    currentScore,
    candidates: evaluated,
  };
}

export async function measurePageBlocks({ url, measures, locale = 'ru' }) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: locale === 'ru' ? 'ru-RU' : 'en-GB', reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('main section', { timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(1200);
    // Переходы вернули бы старую геометрию сразу после изменения ширины.
    await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important;}' });
    const blocks = await page.evaluate(collectBlocksInPage);

    const decisions = [];
    for (const block of blocks) {
      // «Сирота» — одинокое слово в последней строке. Лечится распределением
      // переносов при той же ширине: ни мера, ни число строк не меняются.
      if (block.lines > 1 && block.lastRatio < 0.25) {
        decisions.push({ ...block, action: 'pretty', reason: 'последняя строка — одно слово: балансируем переносы без изменения ширины' });
        continue;
      }
      const healthy = block.charsPerLine <= 85
        && block.slack < block.parentInner * 0.3
        && block.lastRatio >= 0.25;
      if (healthy) {
        decisions.push({ ...block, action: 'keep', reason: 'дефекта нет: строка в норме, блок занимает свою ширину' });
        continue;
      }
      // Только расширение: сужение добавляет переносы, а это запрещено принципом.
      const widths = new Set([Math.round(block.width)]);
      for (const em of measures) {
        const w = Math.round(em * block.fontPx);
        if (w > block.width) widths.add(w);
      }
      for (let w = Math.round(block.width) + 24; w <= Math.round(block.parentInner); w += 24) widths.add(w);
      const candidates = [];
      for (const w of [...widths].sort((a, b) => a - b)) {
        if (w < 220 || w > block.parentInner + 1) continue;
        await page.evaluate(setBlockWidth, { index: block.index, px: w });
        await page.evaluate(nextFrame);
        const measured = await page.evaluate(readBlock, { index: block.index });
        if (measured) candidates.push({ px: w, ...measured });
      }
      await page.evaluate(resetBlockWidth, { index: block.index });
      const decision = decideWidth({ current: block, candidates });
      decisions.push({
        ...block,
        action: decision.action,
        chosen: decision.action === 'resize' ? candidates.find((c) => Math.round(c.width) === Math.round(decision.width)) : null,
        gain: decision.gain || 0,
        reason: decision.action === 'resize'
          ? (block.charsPerLine > 85 ? 'дефект чтения: слишком длинная строка' : 'раскладка улучшается без лишних переносов')
          : 'изменение не даёт выигрыша — оставляем исходное оформление',
        candidates,
      });
    }
    return { url, blocks, decisions };
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

/** CSS только для принятых изменений. Пустой план — законный результат. */
export function renderPlanCss({ route, decisions, source = '' }) {
  const accepted = decisions.filter((d) => d.action === 'resize' && d.chosen);
  const pretty = decisions.filter((d) => d.action === 'pretty');
  const header = `/* Design Engine · план раскладки для ${route}
   Сгенерировано измерением реальной страницы ${new Date().toISOString()}.
   Источник шкалы: ${source}.
   Изменено ширин: ${accepted.length}. Балансировка переносов: ${pretty.length}.
   Остальные блоки оставлены как есть: изменение не улучшало раскладку. */\n`;
  if (!accepted.length && !pretty.length) return `${header}\n/* Изменений нет: страница уже соответствует своей композиции. */\n`;
  const rules = accepted.map((d) => `/* ${d.role} · ${d.chars} знаков · было ${Math.round(d.width)}px / ${d.lines} строк /
   ${d.charsPerLine} зн/строку → стало ${Math.round(d.chosen.width)}px / ${d.chosen.lines} строк /
   ${d.chosen.charsPerLine} зн/строку (выигрыш ${d.gain}) */
${d.selector} { max-width: ${Math.round(d.chosen.width)}px; }`).join('\n');
  const breaks = pretty.length
    ? `\n/* Переносы: одинокое слово в последней строке убирается балансировкой,
   ширина текста не меняется. */\n${pretty.map((d) => `${d.selector} { text-wrap: pretty; }`).join('\n')}\n`
    : '';
  return `${header}\n${rules}\n${breaks}`;
}

export function writePlanToWorktree({ repoPath, css, fileName = 'design-engine.plan.css' }) {
  const target = path.join(repoPath, 'src', 'app', fileName);
  if (!fs.existsSync(path.dirname(target))) throw new Error('В worktree нет каталога src/app');
  fs.writeFileSync(target, css);
  const globals = path.join(repoPath, 'src', 'app', 'globals.css');
  const marker = `@import "./${fileName}";`;
  const current = fs.readFileSync(globals, 'utf8');
  if (!current.includes(marker)) {
    const lines = current.split('\n');
    const firstImport = lines.findIndex((l) => l.startsWith('@import'));
    const at = firstImport >= 0 ? firstImport + 1 : 0;
    lines.splice(at, 0, marker);
    fs.writeFileSync(globals, lines.join('\n'));
  }
  return { cssFile: target, imported: true };
}
