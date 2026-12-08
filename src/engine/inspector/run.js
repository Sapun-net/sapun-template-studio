import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { MEDIA_DIR, ensureDir, nowIso, sha256File } from '../../util.js';
import { collectPage } from './collect-in-page.js';
import { evaluateRules, RULESET_VERSION } from './rules.js';
import { diffPng } from '../pixel.js';
import { saveFindings, getBaseline, saveBaseline, finishAudit } from '../store.js';

const require = createRequire(import.meta.url);

const AXE_PATH = (() => {
  try { return require.resolve('axe-core/axe.min.js'); } catch { return ''; }
})();

const CLASS_RANK = { defect: 0, deviation: 1, recommendation: 2 };


/** Cookie banners are chrome, not page layout: dismiss them before measuring. */
async function dismissConsent(page) {
  try {
    const clicked = await page.evaluate(() => {
      const labels = /^(Отклонить|Принять|Разрешить|Reject|Decline|Deny|Accept all|Accept)$/i;
      const candidates = [...document.querySelectorAll('button, [role="button"]')].slice(0, 60);
      const hit = candidates.find((el) => labels.test((el.textContent || '').trim()));
      if (!hit) return false;
      hit.click();
      return true;
    });
    if (clicked) await page.waitForTimeout(250);
  } catch { /* no banner */ }
}

async function settle(page) {
  await page.waitForTimeout(400);
  try { await page.evaluate(() => document.fonts?.ready); } catch { /* ignore */ }
  try {
    await page.evaluate(async () => {
      const step = 700;
      const max = Math.min(document.documentElement.scrollHeight, 9000);
      for (let y = 0; y < max; y += step) {
        window.scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 35));
      }
      window.scrollTo(0, 0);
    });
  } catch { /* page may navigate */ }
  await page.waitForTimeout(350);
  try { await page.evaluate(() => window.scrollTo(0, 0)); } catch { /* ignore */ }
  await page.waitForTimeout(150);
}

async function runAxe(page) {
  if (!AXE_PATH) return { available: false, violations: [] };
  try {
    await page.addScriptTag({ path: AXE_PATH });
    const result = await page.evaluate(async () => {
      // eslint-disable-next-line no-undef
      const r = await window.axe.run(document, { resultTypes: ['violations'], runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
      return r.violations.map((v) => ({
        id: v.id, impact: v.impact, help: v.help,
        nodes: v.nodes.slice(0, 5).map((n) => ({ target: (n.target || []).join(' '), summary: (n.failureSummary || '').slice(0, 300) })),
      }));
    });
    return { available: true, violations: result };
  } catch (err) {
    return { available: false, error: err.message, violations: [] };
  }
}

function axeFindings(axe, ctx) {
  const out = [];
  for (const v of axe.violations) {
    for (const node of v.nodes) {
      out.push({
        rule: 'D6', class: 'defect',
        severity: v.impact === 'critical' || v.impact === 'serious' ? 'major' : 'minor',
        route: ctx.route, viewport: ctx.viewport, locale: ctx.locale,
        selector: node.target || '', reason: `${v.help} (axe: ${v.id})`,
        measured: { axeId: v.id, impact: v.impact, summary: node.summary },
        expected: { wcag: '2.1 AA' }, blocking: v.impact === 'critical',
        confidence: 'measured',
      });
    }
  }
  return out;
}

const safeName = (s) => String(s || '').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 120) || 'root';

async function cropFinding(page, finding, file) {
  if (!finding.selector) return '';
  try {
    const loc = page.locator(finding.selector).first();
    if (await loc.count() === 0) return '';
    const box = await loc.boundingBox({ timeout: 3000 }).catch(() => null);
    if (!box || box.width < 8 || box.height < 8) return '';
    const clip = {
      x: Math.max(0, box.x - 6),
      y: Math.max(0, box.y - 6),
      width: Math.min(box.width + 12, 1600),
      height: Math.min(box.height + 12, 1200),
    };
    await page.screenshot({ path: file, clip, timeout: 8000, animations: 'disabled', caret: 'hide' });
    return file;
  } catch { return ''; }
}

/**
 * Audit an existing site read-only. Never writes to the target.
 */
export async function runInspector({ auditId, projectId, baseUrl, routes, widths = [1440, 390], locales = ['en'], brand = null, maxCrops = 80, screenshots = true, regression = true, onProgress = () => {} }) {
  const auditDir = ensureDir(path.join(MEDIA_DIR, 'audits', auditId));
  const shotsDir = ensureDir(path.join(auditDir, 'shots'));
  const cropsDir = ensureDir(path.join(auditDir, 'crops'));

  const findings = [];
  const cells = [];
  let cropCount = 0;
  let axeAvailable = null;
  let browser;
  const total = routes.length * widths.length * locales.length;
  let done = 0;

  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    for (const locale of locales) {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 1000 },
        locale: locale === 'ru' ? 'ru-RU' : locale === 'ka' ? 'ka-GE' : 'en-GB',
        deviceScaleFactor: 1,
        reducedMotion: 'reduce',
      });
      const page = await context.newPage();
      for (const width of widths) {
        await page.setViewportSize({ width, height: width <= 500 ? 844 : width <= 800 ? 1024 : 1000 });
        for (const route of routes) {
          const url = new URL(route, baseUrl).toString();
          const cell = { route, width, locale, url, status: 'ok', findings: 0 };
          const ctx = { route, viewport: width, locale };
          try {
            // networkidle never settles on apps that poll (or on a local dev build);
            // wait for the document, then for the real content and fonts.
            let resp = null;
            try {
              resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
            } catch (err) {
              if (/Timeout/i.test(err.message)) resp = null; else throw err;
            }
            await page.waitForSelector('main, body > div', { timeout: 15000 }).catch(() => {});
            await dismissConsent(page);
            cell.httpStatus = resp ? resp.status() : 0;
            await settle(page);
            const metrics = await page.evaluate(collectPage, { locale });
            const axe = await runAxe(page);
            if (axeAvailable === null) axeAvailable = axe.available;

            const cellFindings = evaluateRules(metrics, { brand, ...ctx });
            for (const f of axe.violations.length ? axeFindings(axe, ctx) : []) cellFindings.push(f);
            for (const f of cellFindings) {
              f.auditId = auditId;
              f.findingKey = `${f.rule}|${f.selector}|${width}|${locale}`;
            }
            findings.push(...cellFindings);
            cell.findings = cellFindings.length;

            const shot = screenshots ? path.join(shotsDir, `${safeName(route)}-${locale}-${width}.png`) : '';
            if (screenshots) {
              await page.screenshot({ path: shot, fullPage: width >= 1024, timeout: 30000, animations: 'disabled', caret: 'hide' }).catch(() => {});
              cell.screenshot = shot;
            }

            if (regression && width >= 1024) {
              const baseline = getBaseline(projectId, 'production_start', route, width, locale);
              if (baseline?.mediaPath && fs.existsSync(baseline.mediaPath) && fs.existsSync(shot)) {
                const diff = diffPng(baseline.mediaPath, shot);
                cell.regression = diff;
                if (diff.comparable && diff.changed_tiles_pct > 0.5) {
                  const blockAt = Number(brand?.thresholds?.regression_block_pct ?? 2);
                  findings.push({
                    rule: 'R15', class: 'deviation',
                    severity: diff.changed_tiles_pct > blockAt ? 'major' : 'minor',
                    route, viewport: width, locale, selector: '',
                    reason: `Визуальная регрессия против production_start: ${diff.changed_tiles_pct}% изменившихся тайлов`,
                    measured: diff, expected: { changedPct: `<= 0.5% (блок при > ${blockAt}%)` },
                    crop: shot, blocking: diff.changed_tiles_pct > blockAt, confidence: 'measured',
                    auditId,
                  });
                }
              }
            }
          } catch (err) {
            cell.status = 'error';
            cell.error = err.message.split('\n')[0];
          }
          cells.push(cell);
          done++;
          onProgress({ done, total, cell });
        }
      }
      await context.close();
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
  }

  // crops for the most important findings, deterministic order
  const ordered = [...findings].sort((a, b) => (CLASS_RANK[a.class] ?? 3) - (CLASS_RANK[b.class] ?? 3));
  if (cropCount < maxCrops) {
    const browser2 = await chromium.launch({ channel: 'chrome', headless: true }).catch(() => null);
    if (browser2) {
      try {
        const byLocale = new Map();
        for (const f of ordered) {
          if (cropCount >= maxCrops) break;
          if (!f.selector || f.class === 'recommendation') continue;
          if (!byLocale.has(f.locale)) {
            const context = await browser2.newContext({ viewport: { width: f.viewport || 1440, height: 1000 }, locale: f.locale === 'ru' ? 'ru-RU' : 'en-GB' });
            byLocale.set(f.locale, { context, page: await context.newPage(), width: f.viewport });
          }
          const entry = byLocale.get(f.locale);
          try {
            if (entry.width !== f.viewport) {
              await entry.page.setViewportSize({ width: f.viewport, height: f.viewport <= 500 ? 844 : 1000 });
              entry.width = f.viewport;
            }
            await entry.page.goto(new URL(f.route, baseUrl).toString(), { waitUntil: 'domcontentloaded', timeout: 30000 });
            await entry.page.waitForTimeout(300);
            const file = path.join(cropsDir, `${safeName(f.findingKey || f.rule)}.png`);
            const saved = await cropFinding(entry.page, f, file);
            if (saved) { f.crop = saved; cropCount++; }
          } catch { /* crop is best-effort evidence */ }
        }
        for (const { context } of byLocale.values()) await context.close().catch(() => {});
      } finally {
        await browser2.close().catch(() => {});
      }
    }
  }

  // dedupe before persisting
  const seen = new Set();
  const unique = [];
  for (const f of findings) {
    const key = f.findingKey || `${f.rule}|${f.selector}|${f.viewport}|${f.locale}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(f);
  }

  const summary = {
    ruleset: RULESET_VERSION,
    axeAvailable: Boolean(axeAvailable),
    cells: cells.length,
    failedCells: cells.filter((c) => c.status === 'error').length,
    findings: unique.length,
    byClass: unique.reduce((acc, f) => { acc[f.class] = (acc[f.class] || 0) + 1; return acc; }, {}),
    byRule: unique.reduce((acc, f) => { acc[f.rule] = (acc[f.rule] || 0) + 1; return acc; }, {}),
    blocking: unique.filter((f) => f.blocking).length,
    routeResults: cells,
    finishedAt: nowIso(),
  };

  saveFindings(auditId, unique);
  finishAudit(auditId, { status: 'done', summary });
  return { summary, findings: unique, cells };
}

/**
 * Snapshot the current live state. `production_start` is a comparison base, not an approval.
 */
export async function captureBaselines({ projectId, baseUrl, routes, widths = [1440, 390], locales = ['en'], kind = 'production_start', onProgress = () => {} }) {
  const root = ensureDir(path.join(MEDIA_DIR, 'baselines', projectId, kind));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const saved = [];
  const total = routes.length * widths.length * locales.length;
  let done = 0;
  try {
    for (const locale of locales) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: locale === 'ru' ? 'ru-RU' : 'en-GB', deviceScaleFactor: 1 });
      const page = await context.newPage();
      for (const width of widths) {
        await page.setViewportSize({ width, height: width <= 500 ? 844 : 1000 });
        for (const route of routes) {
          try {
            await page.goto(new URL(route, baseUrl).toString(), { waitUntil: 'domcontentloaded', timeout: 45000 });
            await page.waitForSelector('main, body > div', { timeout: 15000 }).catch(() => {});
            await settle(page);
            const file = path.join(root, `${safeName(route)}-${locale}-${width}.png`);
            ensureDir(path.dirname(file));
            await page.screenshot({ path: file, fullPage: width >= 1024, timeout: 30000, animations: 'disabled', caret: 'hide' });
            const sha = await sha256File(file);
            const signature = await page.evaluate(() => ({
              pageHeight: document.documentElement.scrollHeight,
              sectionCount: document.querySelectorAll('main > section').length,
              h1: document.querySelector('h1') ? getComputedStyle(document.querySelector('h1')).fontSize : '',
            }));
            saveBaseline({ projectId, kind, route, viewport: width, locale, mediaPath: file, sha256: sha, signature });
            saved.push({ route, width, locale, file, sha });
          } catch (err) {
            saved.push({ route, width, locale, error: err.message.split('\n')[0] });
          }
          done++;
          onProgress({ done, total, route, width, locale });
        }
      }
      await context.close();
    }
  } finally {
    await browser.close().catch(() => {});
  }
  return { saved, kind };
}
