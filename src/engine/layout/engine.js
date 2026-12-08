import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { MEDIA_DIR, ensureDir, sha256, nowIso } from '../../util.js';
import { loadBrand, listPatterns, loadContent, renderSection, buildDocument } from './render.js';
import { measureComposition } from './measure-in-page.js';
import { saveCompositionPlan } from '../store.js';
import { approvedPatternSlugs } from '../library.js';

const PATTERN_FOR_TYPE = {
  hero: ['hero', 'section-intro'],
  'section-intro': ['section-intro'],
  'media-text': ['media-text', 'section-intro'],
  cards: ['cards', 'section-intro'],
  stats: ['stats'],
  cta: ['cta', 'section-intro'],
};

/**
 * Variants in preference order, filtered by the slots the content actually
 * provides. A variant that needs media never runs for text-only content.
 */
/** A fallback pattern must be able to carry every non-empty slot of the content. */
export function slotsCoverContent(pattern, section) {
  const declared = pattern.manifest?.slots || {};
  const contentKeys = ['eyebrow', 'heading', 'body', 'actions', 'note', 'media', 'bullets', 'items', 'stats', 'steps'];
  return contentKeys.every((key) => {
    const value = section?.[key];
    const has = Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null && String(value).trim() !== '';
    return !has || Boolean(declared[key]);
  });
}

export function variantCandidates(pattern, section) {
  const list = pattern.manifest?.variants || [{ id: 'default' }];
  return list.filter((v) => (v.requires || []).every((slot) => {
    const value = section?.[slot];
    return Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null && String(value).trim() !== '';
  })).map((v) => v.id);
}

/**
 * Content-driven choice: among variants that satisfy the contract, prefer the
 * one whose measured body line length sits closest to the middle of the
 * brand corridor, with a full last line. Not a fixed measure for every block.
 */
export function scoreVariant(slotMeasurements, corridor = [22, 38]) {
  const body = slotMeasurements?.body;
  if (!body || !body.fontPx) return 0;
  const em = (body.maxLine || 0) / body.fontPx;
  const mid = (corridor[0] + corridor[1]) / 2;
  const overflow = em > corridor[1] ? (em - corridor[1]) * 4 : 0;
  const fillPenalty = body.fill ? (1 - Math.min(1, body.fill)) * 12 : 0;
  return Math.abs(em - mid) + overflow + fillPenalty;
}

/** Contract check against measured geometry. Never against character counts. */
export function evaluateFit(block, manifest, mode = 'design') {
  const reasons = [];
  if (!block) return { ok: false, reasons: ['паттерн не отрендерился'] };
  if (block.overflowX) reasons.push('горизонтальное переполнение');
  for (const [name, slot] of Object.entries(manifest.slots || {})) {
    const m = block.slots?.[name];
    if (!m) {
      if (slot.required) reasons.push(`слот «${name}» отсутствует`);
      continue;
    }
    if (slot.required && m.empty) reasons.push(`слот «${name}» пуст`);
    if (mode === 'verify') continue;
    if (slot.max_lines && m.lines > slot.max_lines) reasons.push(`«${name}»: ${m.lines} строк > ${slot.max_lines}`);
    if (slot.min_lines && m.lines > 0 && m.lines < slot.min_lines) reasons.push(`«${name}»: ${m.lines} строк < ${slot.min_lines}`);
    if (slot.max_items && m.count > slot.max_items) reasons.push(`«${name}»: ${m.count} элементов > ${slot.max_items}`);
    if (slot.min_items && m.count < slot.min_items) reasons.push(`«${name}»: ${m.count} элементов < ${slot.min_items}`);
    if (slot.item_max_lines && m.itemMaxLines > slot.item_max_lines) reasons.push(`«${name}»: карточка ${m.itemMaxLines} строк > ${slot.item_max_lines}`);
    if (slot.aspect && m.aspect && !slot.aspect.some((a) => Math.abs(a - m.aspect) < 0.03)) reasons.push(`«${name}»: пропорция ${m.aspect} вне ${slot.aspect.join('/')}`);
  }
  return { ok: reasons.length === 0, reasons };
}

function galleryDocument({ brand, baseCss, patterns, content, width }) {
  const used = new Map();
  const parts = [];
  let n = 0;
  const plan = [];
  for (const section of content.sections) {
    const order = PATTERN_FOR_TYPE[section.type] || [section.type];
    for (const slug of order) {
      const pattern = patterns.find((p) => p.slug === slug);
      if (!pattern) continue;
      const variant = variantCandidates(pattern, section)[0] || 'default';
      n += 1;
      const id = `c${n}`;
      plan.push({ id, kind: section.type, pattern: slug, variant });
      parts.push(`<div data-candidate="${id}" data-pattern="${slug}" data-variant="${variant}">${renderSection(pattern, section, variant)}</div>`);
      used.set(slug, pattern);
    }
    break; // only the first content section is measured in the gallery
  }
  return { html: buildDocument({ brand, baseCss, usedPatterns: [...used.values()], sectionsHtml: parts.join('\n'), title: 'candidates' }), plan };
}

async function measureHtml(page, html, width, selector) {
  await page.setViewportSize({ width, height: width <= 500 ? 844 : 1000 });
  await page.setContent(html, { waitUntil: 'load' });
  await page.waitForTimeout(120);
  return page.evaluate(measureComposition, { selector });
}

const SCREENSHOT_WIDTHS = [1440, 390];

/**
 * Mandatory acceptance checks for a composition.
 * Any non-empty result means the build is FAIL, never PASS.
 */
export function evaluateComposition({ verification = {}, decisions = [], expectedSections = 0, shots = {}, shotsExist = () => true }) {
  const failures = [];
  const widths = Object.keys(verification);
  if (!widths.length) failures.push('ни одна ширина не измерена');
  for (const [width, v] of Object.entries(verification)) {
    if (v.docOverflowX) failures.push(`${width}px: горизонтальное переполнение документа`);
    if (!v.sections?.length) failures.push(`${width}px: секции не измерены`);
    for (const s of v.sections || []) {
      if (s.overflowX) failures.push(`${width}px · ${s.pattern}: переполнение секции`);
      if (!s.fit?.ok) failures.push(`${width}px · ${s.pattern}: ${(s.fit?.reasons || ['контракт не подтверждён']).join('; ')}`);
    }
  }
  if (decisions.length !== expectedSections) failures.push(`собрано ${decisions.length} из ${expectedSections} секций`);
  for (const width of SCREENSHOT_WIDTHS) {
    if (!shotsExist(shots[width])) failures.push(`не снят снимок ${width}px`);
  }
  return failures;
}

/**
 * Build a composition from approved patterns under measured content fit.
 */
export async function buildComposition({ projectId, brandSlug = 'sapun', contentId, beforeUrl = '', widths = [320, 390, 768, 1024, 1440, 1920], mode = 'approved' }) {
  const approvedMode = mode !== 'candidates';
  let allowed = null;
  if (approvedMode) {
    const gate = approvedPatternSlugs(brandSlug);
    if (!gate.ok) {
      return {
        status: 'NOT_APPROVED',
        mode: 'approved',
        message: gate.reason,
        verification: gate.verification,
        hint: 'Утверждённая сборка использует только locked-компоненты с проверенными хешами. Утвердите компоненты во вкладке «Библиотека» или переключитесь в режим кандидатов.',
      };
    }
    allowed = new Set(gate.slugs);
  }

  const { brand, baseCss } = loadBrand(brandSlug);
  const allPatterns = listPatterns(brandSlug);
  const patterns = allowed ? allPatterns.filter((p) => allowed.has(p.slug)) : allPatterns;
  if (!patterns.length) throw new Error('В библиотеке нет утверждённых секций');
  const content = loadContent(brandSlug, contentId);

  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const decisions = [];
  let noFit = [];

  try {
    for (let i = 0; i < content.sections.length; i++) {
      const section = content.sections[i];
      const order = (PATTERN_FOR_TYPE[section.type] || [section.type]).filter((slug) => patterns.some((p) => p.slug === slug));
      const attempts = [];
      let chosen = null;

      for (const slug of order) {
        const pattern = patterns.find((p) => p.slug === slug);
        if (!slotsCoverContent(pattern, section)) {
          attempts.push({ pattern: slug, ok: false, reasons: ['у паттерна нет слотов под это содержание'] });
          continue;
        }
        const corridor = brand.thresholds?.line_length_em || [22, 38];
        const scored = [];
        for (const variant of variantCandidates(pattern, section)) {
          const html = buildDocument({
            brand, baseCss, usedPatterns: [pattern],
            sectionsHtml: renderSection(pattern, section, variant),
            title: `${slug} · ${variant}`,
          });
          const d1440 = await measureHtml(page, html, 1440, '[data-pattern]');
          const block1440 = d1440.blocks[0];
          const fit = evaluateFit(block1440, pattern.manifest, 'design');
          if (!fit.ok) {
            attempts.push({ pattern: slug, variant, ok: false, reasons: fit.reasons });
            continue;
          }
          scored.push({ variant, block1440, html, score: scoreVariant(block1440?.slots, corridor) });
        }
        scored.sort((a, b) => a.score - b.score);
        for (const candidate of scored) {
          const d390 = await measureHtml(page, candidate.html, 390, '[data-pattern]');
          const verify = evaluateFit(d390.blocks[0], pattern.manifest, 'verify');
          attempts.push({ pattern: slug, variant: candidate.variant, ok: verify.ok, score: Math.round(candidate.score * 10) / 10, reasons: verify.reasons });
          if (!verify.ok) continue;
          chosen = {
            pattern: slug, variant: candidate.variant,
            measurements: candidate.block1440, verify390: d390.blocks[0],
            patternRef: pattern, score: candidate.score,
          };
          break;
        }
        if (chosen) break;
      }

      if (!chosen) {
        noFit.push({ index: i, type: section.type, heading: section.heading, attempts });
        break;
      }
      decisions.push({ index: i, type: section.type, pattern: chosen.pattern, variant: chosen.variant, measurements: chosen.measurements, patternRef: chosen.patternRef, score: chosen.score });
    }

    if (noFit.length) {
      return {
        status: 'NO_FIT',
        noFit,
        decisions: decisions.map(stripRef),
        message: 'Ни один утверждённый паттерн не выдержал измерение. Нужен новый вариант — предложить владельцу.',
        htmlHash: '',
      };
    }

    const usedPatterns = [...new Set(decisions.map((d) => d.pattern))].map((slug) => patterns.find((p) => p.slug === slug));
    const sectionsHtml = decisions.map((d) => renderSection(d.patternRef, content.sections[d.index], d.variant)).join('\n');
    const html = buildDocument({ brand, baseCss, usedPatterns, sectionsHtml, title: `${content.title} — композиция` });
    const htmlHash = sha256(html);

    const planId = `lay_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const outDir = ensureDir(path.join(MEDIA_DIR, 'layout', planId));
    fs.writeFileSync(path.join(outDir, 'preview.html'), html);

    // final verification across widths
    const verification = {};
    for (const width of widths) {
      const measured = await measureHtml(page, html, width, '[data-pattern]');
      const perSection = measured.blocks.map((b) => ({
        pattern: b.pattern, variant: b.variant,
        // full contract is mandatory at the design width; narrower widths must not overflow
        fit: evaluateFit(b, patterns.find((p) => p.slug === b.pattern)?.manifest || {}, width >= 1440 ? 'design' : 'verify'),
        overflowX: b.overflowX,
        headingLines: b.slots?.heading?.lines || 0,
        bodyLines: b.slots?.body?.lines || 0,
        bodyFill: b.slots?.body?.fill || 0,
      }));
      verification[width] = { docOverflowX: measured.docOverflowX, pageHeight: measured.pageHeight, sections: perSection };
    }

    // screenshots of the built page
    const shots = {};
    for (const width of SCREENSHOT_WIDTHS) {
      await page.setViewportSize({ width, height: width <= 500 ? 844 : 1000 });
      await page.setContent(html, { waitUntil: 'load' });
      await page.waitForTimeout(150);
      const file = path.join(outDir, `after-${width}.png`);
      await page.screenshot({ path: file, fullPage: true });
      shots[width] = file;
    }

    // before screenshots from the live page (read-only)
    if (beforeUrl) {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: content.locale === 'ru' ? 'ru-RU' : 'en-GB', reducedMotion: 'reduce' });
      const live = await ctx.newPage();
      try {
        await live.goto(beforeUrl, { waitUntil: 'networkidle', timeout: 45000 });
        for (const width of SCREENSHOT_WIDTHS) {
          await live.setViewportSize({ width, height: width <= 500 ? 844 : 1000 });
          await live.waitForTimeout(500);
          const file = path.join(outDir, `before-${width}.png`);
          await live.screenshot({ path: file, fullPage: true });
          shots[`before-${width}`] = file;
        }
      } catch { /* before is evidence, not a blocker */ }
      await ctx.close();
    }

    // PASS is granted only when every mandatory browser check passed.
    const failures = evaluateComposition({
      verification,
      decisions,
      expectedSections: content.sections.length,
      shots,
      shotsExist: (file) => Boolean(file && fs.existsSync(file) && fs.statSync(file).size > 1000),
    });

    const status = failures.length ? 'FAIL' : 'PASS';
    const compare = comparisonHtml({ content, decisions, verification, shots, planId });
    fs.writeFileSync(path.join(outDir, 'compare.html'), compare);

    const planDbId = saveCompositionPlan({
      projectId,
      route: content.route,
      locale: content.locale,
      contentHash: sha256(fs.readFileSync(content.path, 'utf8')),
      chain: decisions.map((d) => ({ type: d.type, pattern: d.pattern, variant: d.variant, score: Math.round((d.score || 0) * 10) / 10, fit: 'PASS' })),
      measurements: verification,
      status: status === 'PASS' ? 'rendered' : 'failed',
      previewPath: path.join(outDir, 'preview.html'),
    });

    return {
      status,
      mode: approvedMode ? 'approved' : 'candidates',
      failures,
      planId: planDbId,
      htmlHash,
      dir: outDir,
      previewUrl: `/media/layout/${planId}/preview.html`,
      compareUrl: `/media/layout/${planId}/compare.html`,
      decisions: decisions.map(stripRef),
      verification,
      shots,
      generatedAt: nowIso(),
    };
  } finally {
    await browser.close().catch(() => {});
  }
}

const stripRef = (d) => ({
  index: d.index, type: d.type, pattern: d.pattern, variant: d.variant, score: Math.round((d.score || 0) * 10) / 10,
  slots: Object.fromEntries(Object.entries(d.measurements?.slots || {}).map(([k, v]) => [k, { lines: v.lines, fill: v.fill, maxLine: v.maxLine, fontPx: v.fontPx, count: v.count }])),
});

function comparisonHtml({ content, decisions, verification, shots, planId }) {
  const rows = decisions.map((d) => `<tr><td>${d.index + 1}</td><td>${escapeHtml(d.type)}</td><td>${escapeHtml(d.pattern)}</td><td>${escapeHtml(d.variant)}</td><td>${d.measurements?.slots?.heading?.lines ?? '—'}</td><td>${d.measurements?.slots?.body?.lines ?? '—'}</td><td>${d.measurements?.slots?.body?.fill ? Math.round(d.measurements.slots.body.fill * 100) + '%' : '—'}</td></tr>`).join('');
  const verif = Object.entries(verification).map(([w, v]) => `<tr><td>${w}</td><td>${v.docOverflowX ? 'FAIL' : 'OK'}</td><td>${v.pageHeight}</td><td>${v.sections.map((s) => `${escapeHtml(s.pattern)}: ${s.fit.ok ? 'PASS' : s.fit.reasons.join('; ')}`).join('<br>')}</td></tr>`).join('');
  const before1440 = shots['before-1440'] ? path.basename(shots['before-1440']) : '';
  const after1440 = shots['after-1440'] ? path.basename(shots['after-1440']) : '';
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Композиция ${escapeHtml(content.title)}</title>
<style>
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif;background:#f1ece2;color:#1a1814}
header{padding:18px 22px;border-bottom:1px solid #d9d0bf;background:#fffdf7}
h1{margin:0 0 4px;font-size:18px} .meta{color:#736c5f;font-size:12px}
nav{padding:10px 22px;background:#fffdf7;border-bottom:1px solid #d9d0bf;display:flex;gap:8px}
button{border:1px solid #d9d0bf;background:#fff;padding:6px 12px;border-radius:8px;cursor:pointer;font-size:13px}
button[aria-pressed="true"]{background:#1a1814;color:#fff;border-color:#1a1814}
.pane{display:none;padding:16px 22px} .pane.on{display:block}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:14px;align-items:start}
.col{background:#fffdf7;border:1px solid #d9d0bf;border-radius:10px;overflow:hidden}
.col h2{font-size:12px;text-transform:uppercase;letter-spacing:.08em;margin:0;padding:10px 12px;border-bottom:1px solid #d9d0bf;color:#736c5f}
.scroll{height:70vh;overflow:auto}
.scroll img{display:block;width:100%}
table{border-collapse:collapse;width:100%;background:#fffdf7;font-size:13px}
th,td{border:1px solid #d9d0bf;padding:8px 10px;text-align:left;vertical-align:top}
th{background:#f4efe4;font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:#736c5f}
iframe{width:100%;height:70vh;border:1px solid #d9d0bf;border-radius:10px;background:#fff}
</style></head><body>
<header><h1>${escapeHtml(content.title)} — исходный и улучшенный вариант</h1>
<div class="meta">План ${escapeHtml(planId)} · ${decisions.length} секции · собрано Layout Engine из утверждённых паттернов · production не изменялся</div></header>
<nav><button data-pane="compare" aria-pressed="true">Было / стало</button><button data-pane="preview" aria-pressed="false">Предпросмотр</button><button data-pane="plan" aria-pressed="false">Замеры и решения</button></nav>
<section class="pane on" id="p-compare"><div class="cols">
<div class="col"><h2>Production · ${new Date().toISOString().slice(0, 10)}</h2><div class="scroll" id="left">${before1440 ? `<img src="${before1440}" alt="Текущая страница">` : '<p style="padding:12px">Снимок production недоступен</p>'}</div></div>
<div class="col"><h2>Композиция Design Engine</h2><div class="scroll" id="right">${after1440 ? `<img src="${after1440}" alt="Собранная страница">` : ''}</div></div>
</div></section>
<section class="pane" id="p-preview"><iframe src="preview.html"></iframe></section>
<section class="pane" id="p-plan">
<table><thead><tr><th>#</th><th>Тип содержания</th><th>Паттерн</th><th>Вариант</th><th>Строк H</th><th>Строк body</th><th>Заполнение</th></tr></thead><tbody>${rows}</tbody></table>
<h3 style="font-size:13px;margin:18px 0 6px">Проверка по ширинам</h3>
<table><thead><tr><th>Ширина</th><th>Overflow</th><th>Высота</th><th>Контракт</th></tr></thead><tbody>${verif}</tbody></table>
</section>
<script>
const panes=[...document.querySelectorAll('.pane')];const btns=[...document.querySelectorAll('nav button')];
btns.forEach(b=>b.onclick=()=>{btns.forEach(x=>x.setAttribute('aria-pressed',String(x===b)));panes.forEach(p=>p.classList.toggle('on',p.id==='p-'+b.dataset.pane));});
const l=document.getElementById('left'),r=document.getElementById('right');let lock=false;
l.addEventListener('scroll',()=>{if(lock)return;lock=true;const p=l.scrollTop/Math.max(1,l.scrollHeight-l.clientHeight);r.scrollTop=p*(r.scrollHeight-r.clientHeight);lock=false;});
r.addEventListener('scroll',()=>{if(lock)return;lock=true;const p=r.scrollTop/Math.max(1,r.scrollHeight-r.clientHeight);l.scrollTop=p*(l.scrollHeight-l.clientHeight);lock=false;});
</script></body></html>`;
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
