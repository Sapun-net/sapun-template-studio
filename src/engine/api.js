import { getProject } from '../db.js';
import { RULESET_VERSION } from './inspector/rules.js';
import { runInspector, captureBaselines } from './inspector/run.js';
import { buildComposition } from './layout/engine.js';
import { comparePages } from './compare.js';
import { buildGallery } from './gallery.js';
import { SLOTS, scanSlots, writePlanValue, readPlan, captureSlot, waitForVariant } from './sections.js';
import { libraryMeasures, measurePageBlocks, renderPlanCss, writePlanToWorktree } from './apply.js';
import { listContent } from './layout/render.js';
import { saveComparison, listComparisons } from './store.js';
import { syncBrandLibrary, approveItem, verifyLibrary, ensureBrandShareLocked } from './library.js';
import { listProfessional, renderProfessionalView, renderCompare, decideProfessional, addProfessionalSource, professionalAsset } from './professional.js';
import { discover, freezeApproved, unfreezeApproved, listApproved, approvedSlots, composeApproved, composedView } from './discover.js';
import { understandBrief, collectCandidates, rankCandidates, importCandidate, listDiscovered, researchStatus, loadCatalog, approveDiscovered, verifyDiscovered, composeDiscovered, extractSlots } from './research.js';
import { chromium } from 'playwright-core';
import { buildPreview, listPreviews, stopPreview, composeApp } from './build-preview.js';
import { registerBuiltApp } from './research.js';
import { loadBrand, loadPattern, renderSection, buildDocument } from './layout/render.js';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ROOT as ROOT_DIR } from '../util.js';
import {
  ensureEngineSchema, getClientSite, saveClientSite, setProjectKind, listBrands, getBrand,
  listLibraryItems, getLibraryItem, createAudit, getAudit, listAudits, getFindings, updateFinding,
  listBaselines, listPlans,
} from './store.js';

const jobs = new Map();
const jobView = (j) => ({ id: j.id, kind: j.kind, status: j.status, progress: j.progress, result: j.result, error: j.error, startedAt: j.startedAt, finishedAt: j.finishedAt });

function startJob(kind, fn) {
  const id = `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const job = { id, kind, status: 'running', progress: { done: 0, total: 0 }, result: null, error: '', startedAt: new Date().toISOString(), finishedAt: '' };
  jobs.set(id, job);
  // keep the map small
  if (jobs.size > 50) for (const [k, v] of jobs) { if (v.status !== 'running') jobs.delete(k); }
  Promise.resolve().then(() => fn((progress) => { job.progress = progress; }))
    .then((result) => { job.result = result; job.status = 'done'; job.finishedAt = new Date().toISOString(); })
    .catch((err) => { job.error = err.message; job.status = 'error'; job.finishedAt = new Date().toISOString(); });
  return job;
}

const asArray = (v, fallback = []) => (Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? v.split(/[\n,]/).map((s) => s.trim()).filter(Boolean) : fallback);

export async function handleEngineApi({ req, res, pathname, searchParams, json, readBody }) {
  if (!pathname.startsWith('/api/engine') && !pathname.startsWith('/api/projects') && !pathname.startsWith('/api/library')) return false;
  ensureEngineSchema();

  /* ---------- brands & library ---------- */

  if (pathname === '/api/engine/brands' && req.method === 'GET') {
    let brands = listBrands();
    if (!brands.length) { try { syncBrandLibrary('sapun'); brands = listBrands(); } catch { /* no library yet */ } }
    json(res, 200, { brands });
    return true;
  }

  if (pathname.startsWith('/api/engine/library/') && pathname.endsWith('/sync') && req.method === 'POST') {
    const brand = pathname.split('/')[4];
    try { json(res, 200, syncBrandLibrary(brand)); } catch (err) { json(res, 409, { error: err.message }); }
    return true;
  }

  if (pathname === '/api/engine/library' && req.method === 'GET') {
    const slug = searchParams.get('brand') || 'sapun';
    try {
      const synced = syncBrandLibrary(slug);
      const items = listLibraryItems(synced.brand.id);
      json(res, 200, { brand: synced.brand, items, shared: verifyLibrary(slug).shared });
    } catch (err) { json(res, 409, { error: err.message }); }
    return true;
  }

  if (pathname === '/api/engine/library/gallery' && req.method === 'GET') {
    const slug = new URL(req.url, 'http://x').searchParams.get('brand') || 'sapun';
    try { json(res, 200, buildGallery(slug)); } catch (err) { json(res, 409, { error: err.message }); }
    return true;
  }

  if (pathname === '/api/engine/library/verify' && req.method === 'GET') {
    try { json(res, 200, verifyLibrary(searchParams.get('brand') || 'sapun')); } catch (err) { json(res, 409, { error: err.message }); }
    return true;
  }

  const sharedMatch = pathname.match(/^\/api\/engine\/library\/brand\/([^/]+)\/approve-shared$/);
  if (sharedMatch && req.method === 'POST') {
    try { json(res, 200, { shared: ensureBrandShareLocked(sharedMatch[1], { relock: true }) }); }
    catch (err) { json(res, 409, { error: err.message }); }
    return true;
  }

  const previewMatch = pathname.match(/^\/api\/engine\/library\/items\/([^/]+)\/preview$/);
  if (previewMatch && req.method === 'GET') {
    const item = getLibraryItem(previewMatch[1]);
    if (!item) { json(res, 404, { error: 'Компонент не найден' }); return true; }
    const brandRow = getBrand(item.brandId) || getBrand('sapun');
    try {
      const { brand, baseCss } = loadBrand(brandRow.slug);
      const pattern = loadPattern(brandRow.slug, item.slug);
      const example = pattern.manifest.example || {};
      const variant = (pattern.manifest.adaptations?.[0]?.id) || 'default';
      const html = buildDocument({
        brand, baseCss, usedPatterns: [pattern],
        sectionsHtml: renderSection(pattern, example, variant),
        title: `${item.slug} — preview`,
      });
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(html);
    } catch (err) { json(res, 409, { error: err.message }); }
    return true;
  }

  /* ---------- professional compositions (library of real sources) ---------- */

  if (pathname === '/api/engine/professional' && req.method === 'GET') {
    json(res, 200, listProfessional());
    return true;
  }

  /* ---------- isolated build preview (React / Next / Vite) ---------- */

  if (pathname === '/api/engine/previews' && req.method === 'GET') {
    json(res, 200, { items: listPreviews() });
    return true;
  }

  if (pathname === '/api/engine/previews/build' && req.method === 'POST') {
    const body = await readBody(req);
    const id = String(body.id || '').trim();
    const url = String(body.url || '').trim();
    if (!id || !url) { json(res, 400, { error: 'Нужны id и url архива' }); return true; }
    const job = startJob('preview-build', async (progress) => {
      progress({ done: 0, total: 3, step: 'установка зависимостей' });
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        const rec = await buildPreview(id, url, { browser });
        progress({ done: 3, total: 3, step: 'готово' });
        return rec;
      } finally { await browser.close(); }
    });
    json(res, 200, { jobId: job.id });
    return true;
  }

  const previewStop = pathname.match(/^\/api\/engine\/previews\/([^/]+)\/stop$/);
  if (previewStop && req.method === 'POST') {
    json(res, 200, stopPreview(decodeURIComponent(previewStop[1])));
    return true;
  }

  /* ---------- dynamic research ---------- */

  if (pathname === '/api/engine/research/status' && req.method === 'GET') {
    json(res, 200, researchStatus());
    return true;
  }

  if (pathname === '/api/engine/compose/best' && req.method === 'POST') {
    const body = await readBody(req);
    const ids = Array.isArray(body.ids) ? body.ids.slice(0, 6) : [];
    const content = body.content || {};
    if (!ids.length) { json(res, 400, { error: 'Укажите композиции для сравнения' }); return true; }
    const origin = `http://127.0.0.1:${process.env.STUDIO_ISOLATED_PORT || (Number(process.env.PORT || 4199) + 2)}`;
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    const results = [];
    try {
      const page = await browser.newPage();
      for (const id of ids) {
        try {
          const composed = composeDiscovered(id, content);
          const issues = [];
          for (const width of [1440, 390]) {
            await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
            await page.goto(origin + composed.url, { waitUntil: 'networkidle', timeout: 30000 });
            await page.waitForTimeout(500);
            const found = await page.evaluate(() => {
              const out = [];
              if (document.documentElement.scrollWidth - window.innerWidth > 1) out.push(`переполнение ${document.documentElement.scrollWidth - window.innerWidth}px`);
              for (const el of document.querySelectorAll('h1,h2,h3,p,li,a,button')) {
                if (el.children.length) continue;
                const s = getComputedStyle(el);
                if (/(hidden|clip)/.test(s.overflow) && el.scrollWidth > el.clientWidth + 2) out.push(`обрезан текст: ${el.textContent.trim().slice(0, 35)}`);
              }
              return out.slice(0, 6);
            });
            issues.push(...found.map((f) => `${width}: ${f}`));
          }
          const coverage = composed.slots ? composed.applied / composed.slots : 0;
          const stretched = composed.stretched || [];
          results.push({ id, title: composed.title, key: composed.key, url: composed.url, slots: composed.slots, applied: composed.applied, coverage, issues, stretched, ok: issues.length === 0 && stretched.length === 0, score: (issues.length ? 100 : 0) + stretched.length * 5 + (1 - coverage) * 10 });
        } catch (err) { results.push({ id, error: err.message, score: 999 }); }
      }
    } finally { await browser.close(); }
    results.sort((a, b) => a.score - b.score);
    json(res, 200, { best: results[0] || null, ranking: results });
    return true;
  }

  const discSlots = pathname.match(/^\/api\/engine\/discovered\/([^/]+)\/slots$/);
  if (discSlots && req.method === 'GET') {
    const id = decodeURIComponent(discSlots[1]);
    try {
      const record = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'library', 'discovered', `${id}.json`), 'utf8'));
      if (record.kind === 'app') {
        const { scanAppSlots } = await import('./app-slots.js');
        const previewFile = path.join(DATA_DIR, 'media', 'previews', `${id}.json`);
        const preview = JSON.parse(fs.readFileSync(previewFile, 'utf8'));
        const slots = scanAppSlots(preview.dir).map(({ id: slotId, file, kind, text }) => ({ id: slotId, file, kind, text }));
        json(res, 200, { id, kind: 'app', slots });
        return true;
      }
      const file = path.join(DATA_DIR, 'media', 'discovered', id, record.entry || 'index.html');
      json(res, 200, { id, kind: 'static', slots: extractSlots(fs.readFileSync(file, 'utf8')) });
    } catch (err) { json(res, 404, { error: err.message }); }
    return true;
  }

  const discCompose = pathname.match(/^\/api\/engine\/discovered\/([^/]+)\/compose$/);
  if (discCompose && req.method === 'POST') {
    const body = await readBody(req);
    const id = decodeURIComponent(discCompose[1]);
    try {
      const frozenFile = path.join(DATA_DIR, '..', 'library', 'approved', `discovered-${id}.json`);
      const frozenRec = fs.existsSync(frozenFile) ? JSON.parse(fs.readFileSync(frozenFile, 'utf8')) : null;
      const origin = `http://127.0.0.1:${process.env.STUDIO_ISOLATED_PORT || (Number(process.env.PORT || 4199) + 2)}`;
      // Для React/Next собираем копию с заменёнными слотами в песочнице.
      const result = frozenRec?.kind === 'app'
        ? await composeApp(id, body.content || {})
        : composeDiscovered(id, body.content || {});
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        const page = await browser.newPage();
        result.verification = {};
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
          await page.goto(result.absoluteUrl ? result.absoluteUrl : origin + result.url, { waitUntil: 'networkidle', timeout: 45000 });
          await page.waitForTimeout(900);
          const issues = await page.evaluate(() => {
            const out = [];
            if (document.documentElement.scrollWidth - window.innerWidth > 1) out.push(`горизонтальное переполнение ${document.documentElement.scrollWidth - window.innerWidth}px`);
            for (const el of document.querySelectorAll('h1,h2,h3,p,li,a,button')) {
              if (el.children.length) continue;
              const s = getComputedStyle(el);
              if (/(hidden|clip)/.test(s.overflow) && el.scrollWidth > el.clientWidth + 2) out.push(`обрезан текст: ${el.textContent.trim().slice(0, 40)}`);
            }
            return out.slice(0, 8);
          });
          result.verification[width] = { ok: issues.length === 0, issues };
        }
        result.verification.ok = Object.values(result.verification).every((v) => v?.ok);
      } finally { await browser.close(); }
      json(res, 200, result);
    } catch (err) { json(res, 409, { error: err.message }); }
    return true;
  }

  if (pathname === '/api/engine/discovered' && req.method === 'GET') {
    json(res, 200, { items: listDiscovered() });
    return true;
  }

  const discApprove = pathname.match(/^\/api\/engine\/discovered\/([^/]+)\/approve$/);
  if (discApprove && req.method === 'POST') {
    try { json(res, 200, approveDiscovered(decodeURIComponent(discApprove[1]), { by: 'owner' })); }
    catch (err) { json(res, 409, { error: err.message }); }
    return true;
  }

  const discVerify = pathname.match(/^\/api\/engine\/discovered\/([^/]+)\/verify$/);
  if (discVerify && req.method === 'GET') {
    try { json(res, 200, verifyDiscovered(decodeURIComponent(discVerify[1]))); }
    catch (err) { json(res, 404, { error: err.message }); }
    return true;
  }

  if (pathname === '/api/engine/research' && req.method === 'POST') {
    const body = await readBody(req);
    const brief = String(body.brief || '').trim();
    if (!brief) { json(res, 400, { error: 'Опишите задачу' }); return true; }
    const limit = Math.max(1, Math.min(4, Number(body.limit) || 3));
    const job = startJob('research', async (progress) => {
      progress({ done: 0, total: 4, step: 'агент читает задачу' });
      const design = await understandBrief(brief);
      progress({ done: 1, total: 4, step: 'поиск по источникам' });
      const pool = await collectCandidates(design);
      progress({ done: 2, total: 4, step: `отбор из ${pool.length} кандидатов` });
      const picks = (await rankCandidates(design, pool)).slice(0, limit);
      progress({ done: 3, total: 4, step: `импорт ${picks.length}` });
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      const imported = [];
      try {
        for (const [i, pick] of picks.entries()) {
          try { imported.push(await importCandidate(pick, { browser })); }
          catch (err) {
            // Статическую страницу собрать нельзя — для React/Next собираем изолированное превью.
            if (/index\.html|package\.json|лиценз/i.test(err.message) && pick.download) {
              try {
                progress({ done: 3, total: 4, step: `сборка ${pick.name}` });
                const preview = await buildPreview(pick.id || pick.name, pick.download, { browser });
                imported.push(registerBuiltApp(pick, preview));
              } catch (buildErr) { imported.push({ ...pick, error: `${err.message}; сборка: ${buildErr.message}` }); }
            } else imported.push({ ...pick, error: err.message });
          }
          progress({ done: 3, total: 4, step: `импорт ${i + 1}/${picks.length}` });
        }
      } finally { await browser.close(); }
      return { brief: design, poolSize: pool.length, picks: picks.map((p) => ({ name: p.name, source: p.sourceName, license: p.license, reason: p.reason })), imported };
    });
    json(res, 200, { jobId: job.id });
    return true;
  }

  /* ---------- discovery & approved compositions ---------- */

  if (pathname === '/api/engine/discover' && req.method === 'POST') {
    const body = await readBody(req);
    json(res, 200, discover({ brief: body.brief, categories: body.categories }));
    return true;
  }

  if (pathname === '/api/engine/approved' && req.method === 'GET') {
    json(res, 200, { items: listApproved() });
    return true;
  }

  const approvedSlotsMatch = pathname.match(/^\/api\/engine\/approved\/([^/]+)\/slots$/);
  if (approvedSlotsMatch && req.method === 'GET') {
    try { json(res, 200, { slots: approvedSlots(decodeURIComponent(approvedSlotsMatch[1])) }); }
    catch (err) { json(res, 404, { error: err.message }); }
    return true;
  }

  const approvedCompose = pathname.match(/^\/api\/engine\/approved\/([^/]+)\/compose$/);
  if (approvedCompose && req.method === 'POST') {
    const body = await readBody(req);
    const id = decodeURIComponent(approvedCompose[1]);
    try {
      const result = composeApproved(id, body.content || {});
      // Проверка с фактическим содержанием: браузерная, а не «текст подставился».
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        const page = await browser.newPage();
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
          await page.goto(`http://127.0.0.1:${process.env.PORT || 4199}${result.url}`, { waitUntil: 'networkidle', timeout: 30000 });
          await page.waitForTimeout(600);
          const issues = await page.evaluate(() => {
            const out = [];
            if (document.documentElement.scrollWidth - window.innerWidth > 1) out.push(`горизонтальное переполнение ${document.documentElement.scrollWidth - window.innerWidth}px`);
            for (const el of document.querySelectorAll('h1,h2,h3,p,li,span,a')) {
              if (el.children.length) continue;
              const s = getComputedStyle(el);
              if (s.overflow === 'hidden' && el.scrollWidth > el.clientWidth + 2) out.push(`обрезан текст: ${el.textContent.trim().slice(0, 30)}`);
              if (el.scrollHeight > el.clientHeight + 2 && s.overflow === 'hidden') out.push(`не влезает по высоте: ${el.textContent.trim().slice(0, 30)}`);
            }
            return out.slice(0, 6);
          });
          result.verification = result.verification || {};
          result.verification[width] = { ok: issues.length === 0, issues };
        }
      } finally { await browser.close(); }
      result.verification.ok = Object.values(result.verification).every((v) => v?.ok);
      json(res, 200, result);
    } catch (err) { json(res, 409, { error: err.message }); }
    return true;
  }

  const composedMatch = pathname.match(/^\/api\/engine\/approved\/([^/]+)\/composed\/([a-f0-9]+)$/);
  if (composedMatch && req.method === 'GET') {
    const doc = composedView(decodeURIComponent(composedMatch[1]), composedMatch[2]);
    if (!doc) { json(res, 404, { error: 'Сборка не найдена' }); return true; }
    const rawId = decodeURIComponent(composedMatch[1]);
    const html = renderProfessionalView(rawId.startsWith('test-') ? rawId.slice(5) : rawId, { html: doc.html });
    if (!html) { json(res, 404, { error: 'Вариант не найден' }); return true; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(html);
    return true;
  }

  const assetMatch = pathname.match(/^\/api\/engine\/professional\/asset\/(.+)$/);
  if (assetMatch && req.method === 'GET') {
    const file = professionalAsset(decodeURIComponent(assetMatch[1]));
    if (!file) { json(res, 404, { error: 'Файл не найден' }); return true; }
    const type = ({ '.woff2': 'font/woff2', '.woff': 'font/woff', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' })[path.extname(file).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'content-type': type, 'cache-control': 'public, max-age=86400' });
    fs.createReadStream(file).pipe(res);
    return true;
  }

  if (pathname === '/api/engine/professional/compare' && req.method === 'GET') {
    const html = renderCompare(searchParams.get('a'), searchParams.get('b'));
    if (!html) { json(res, 404, { error: 'Вариант не найден' }); return true; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(html);
    return true;
  }

  if (pathname === '/api/engine/professional/sources' && req.method === 'POST') {
    const body = await readBody(req);
    try { json(res, 200, { source: addProfessionalSource(body) }); } catch (err) { json(res, 400, { error: err.message }); }
    return true;
  }

  const proView = pathname.match(/^\/api\/engine\/professional\/([^/]+)\/view$/);
  if (proView && req.method === 'GET') {
    const html = renderProfessionalView(decodeURIComponent(proView[1]), { embed: searchParams.get('embed') === '1' });
    if (!html) { json(res, 404, { error: 'Вариант не найден' }); return true; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(html);
    return true;
  }

  const proDecide = pathname.match(/^\/api\/engine\/professional\/([^/]+)\/decide$/);
  if (proDecide && req.method === 'POST') {
    const body = await readBody(req);
    const id = decodeURIComponent(proDecide[1]);
    try {
      const decision = decideProfessional(id, { decision: body.decision, by: 'owner' });
      if (body.decision === 'approved') freezeApproved(id, { by: 'owner' });
      if (body.decision !== 'approved') unfreezeApproved(id);
      json(res, 200, { decision });
    }
    catch (err) { json(res, 409, { error: err.message }); }
    return true;
  }

  const approveMatch = pathname.match(/^\/api\/library\/items\/([^/]+)\/approve$/);
  if (approveMatch && req.method === 'POST') {
    const body = await readBody(req);
    const kind = body.kind === 'owner' ? 'owner' : 'test';
    try { json(res, 200, { item: approveItem(approveMatch[1], { kind }) }); } catch (err) { json(res, 409, { error: err.message }); }
    return true;
  }

  /* ---------- jobs ---------- */

  const jobMatch = pathname.match(/^\/api\/engine\/jobs\/([^/]+)$/);
  if (jobMatch && req.method === 'GET') {
    const job = jobs.get(jobMatch[1]);
    if (!job) { json(res, 404, { error: 'Задача не найдена' }); return true; }
    json(res, 200, { job: jobView(job) });
    return true;
  }

  /* ---------- findings ---------- */

  const findingMatch = pathname.match(/^\/api\/engine\/findings\/([^/]+)$/);
  if (findingMatch && req.method === 'PATCH') {
    const body = await readBody(req);
    if (body.status && !['accepted', 'dismissed', 'open'].includes(body.status)) { json(res, 400, { error: 'Недопустимый статус' }); return true; }
    const updated = updateFinding(findingMatch[1], { status: body.status, note: body.note });
    json(res, updated ? 200 : 404, updated ? { finding: updated } : { error: 'Замечание не найдено' });
    return true;
  }

  /* ---------- project-scoped ---------- */

  const projectMatch = pathname.match(/^\/api\/projects\/([^/]+)\/(site|inspector|baseline|composition|compare|apply|sections)(\/.*)?$/);
  if (!projectMatch) return false;
  const project = getProject(projectMatch[1]);
  if (!project) { json(res, 404, { error: 'Проект не найден' }); return true; }
  const projectId = project.id;
  const area = projectMatch[2];
  const rest = projectMatch[3] || '';

  if (area === 'site') {
    if (req.method === 'GET') {
      json(res, 200, { site: getClientSite(projectId), kind: project.kind || 'template' });
      return true;
    }
    if (req.method === 'POST') {
      const body = await readBody(req);
      const baseUrl = String(body.baseUrl || '').trim();
      let parsed;
      try { parsed = new URL(baseUrl); } catch { json(res, 400, { error: 'Укажите корректный http(s) URL сайта' }); return true; }
      if (!['http:', 'https:'].includes(parsed.protocol)) { json(res, 400, { error: 'Только http(s)' }); return true; }
      const routes = asArray(body.routes, ['/']);
      const locales = asArray(body.locales, ['en']);
      const site = saveClientSite({
        projectId,
        baseUrl: parsed.origin,
        repoPath: String(body.repoPath || '').trim(),
        routes: routes.length ? routes : ['/'],
        locales: locales.length ? locales : ['en'],
      });
      json(res, 200, { site, kind: 'existing' });
      return true;
    }
  }

  if (area === 'inspector') {
    if (req.method === 'GET' && !rest) {
      json(res, 200, { audits: listAudits(projectId), site: getClientSite(projectId), baselines: listBaselines(projectId) });
      return true;
    }
    if (req.method === 'GET' && rest.length > 1) {
      const auditId = rest.slice(1);
      const audit = getAudit(auditId);
      if (!audit || audit.projectId !== projectId) { json(res, 404, { error: 'Аудит не найден' }); return true; }
      json(res, 200, { audit, findings: getFindings(auditId) });
      return true;
    }
    if (req.method === 'POST' && rest === '/run') {
      const site = getClientSite(projectId);
      if (!site?.baseUrl) { json(res, 409, { error: 'Сначала подключите существующий сайт' }); return true; }
      const body = await readBody(req);
      const routes = asArray(body.routes, site.routes.length ? site.routes : ['/']);
      const widths = asArray(body.widths, [1440, 390]).map(Number).filter((n) => n >= 320 && n <= 2560);
      const locales = asArray(body.locales, site.locales.length ? site.locales : ['en']);
      const brandSlug = body.brand || project.brand_id || 'sapun';
      const brand = getBrand(brandSlug);
      const auditId = createAudit({
        projectId,
        targetUrl: site.baseUrl,
        rulesetHash: RULESET_VERSION,
        matrix: { routes, widths, locales, brand: brandSlug },
      });
      const job = startJob('inspector', async (progress) => {
        const result = await runInspector({
          auditId, projectId, baseUrl: site.baseUrl,
          routes, widths: widths.length ? widths : [1440, 390], locales: locales.length ? locales : ['en'],
          brand,
          screenshots: body.screenshots !== false,
          regression: body.regression !== false,
          onProgress: progress,
        });
        return { auditId, summary: result.summary };
      });
      json(res, 202, { jobId: job.id, auditId });
      return true;
    }
  }

  if (area === 'baseline') {
    if (req.method === 'POST') {
      const site = getClientSite(projectId);
      if (!site?.baseUrl) { json(res, 409, { error: 'Сначала подключите существующий сайт' }); return true; }
      const body = await readBody(req);
      const kind = body.kind === 'owner_approved' ? 'owner_approved' : 'production_start';
      const routes = asArray(body.routes, site.routes.length ? site.routes : ['/']);
      const widths = asArray(body.widths, [1440, 390]).map(Number);
      const locales = asArray(body.locales, site.locales.length ? site.locales : ['en']);
      const job = startJob('baseline', async (progress) => {
        const result = await captureBaselines({ projectId, baseUrl: site.baseUrl, routes, widths, locales, kind, onProgress: progress });
        return { saved: result.saved.length, kind: result.kind };
      });
      json(res, 202, { jobId: job.id });
      return true;
    }
  }

  if (area === 'sections') {
    if (req.method === 'POST' && rest === '/scan') {
      const body = await readBody(req);
      const repo = String(body.repoPath || getClientSite(projectId)?.repoPath || '').trim();
      const url = String(body.url || '').trim();
      const route = String(body.route || '/ru/services');
      if (!url) { json(res, 400, { error: 'Нужен адрес страницы' }); return true; }
      const job = startJob('sections', async () => {
        const plan = repo ? (readPlan(repo).pages?.[route] || {}) : {};
        return scanSlots({ url, route, brand: body.brand || project.brand_id || 'sapun', plan });
      });
      json(res, 202, { jobId: job.id });
      return true;
    }
    if (req.method === 'POST' && rest === '/preview') {
      const body = await readBody(req);
      const repo = String(body.repoPath || '').trim();
      const url = String(body.url || '').trim();
      const route = String(body.route || '/ru/services');
      const slot = String(body.slot || '');
      const variant = String(body.variant || '');
      if (!repo || !url || !SLOTS[slot]) { json(res, 400, { error: 'Нужны worktree, адрес и слот' }); return true; }
      const job = startJob('sections', async () => {
        const plan = writePlanValue({ repoPath: repo, route, slot, variant });
        const ready = await waitForVariant({ url, slot, variant });
        const shot = await captureSlot({ url, selector: SLOTS[slot].selector, name: `${route.replace(/\W+/g, '_')}-${slot}-${variant}` });
        return { slot, variant, ready, imageUrl: shot.url, plan: plan.pages?.[route] || {} };
      });
      json(res, 202, { jobId: job.id });
      return true;
    }
    if (req.method === 'POST' && rest === '/apply') {
      const body = await readBody(req);
      const repo = String(body.repoPath || '').trim();
      const route = String(body.route || '/ru/services');
      if (!repo) { json(res, 400, { error: 'Нужен worktree' }); return true; }
      const plan = readPlan(repo);
      const page = plan.pages?.[route] || {};
      if (!Object.keys(page).length) { json(res, 409, { error: 'Сначала выберите композицию хотя бы для одного слота' }); return true; }
      const { execFileSync } = await import('node:child_process');
      const text = Object.entries(page).map(([k, v]) => `${k}: ${v}`).join(', ');
      try {
        execFileSync('git', ['add', 'src/design-engine.plan.json'], { cwd: repo });
        execFileSync('git', ['-c', 'user.name=Hermes Agent', '-c', 'user.email=hermes@sapun.net', 'commit', '-m', `Apply library compositions on ${route}: ${text}`], { cwd: repo, stdio: 'pipe' });
        const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repo }).toString().trim();
        json(res, 200, { committed: sha, route, plan: page });
      } catch (err) {
        const msg = (err.stdout?.toString() || err.message || '').split('\n')[0];
        json(res, 409, { error: /nothing to commit/i.test(msg) ? 'План уже применён: изменений нет' : msg });
      }
      return true;
    }
    if (req.method === 'POST' && rest === '/approve') {
      const body = await readBody(req);
      const repo = String(body.repoPath || '').trim();
      const route = String(body.route || '/ru/services');
      if (!repo) { json(res, 400, { error: 'Нужен worktree' }); return true; }
      const plan = readPlan(repo);
      plan.pages = plan.pages || {};
      plan.pages[route] = plan.pages[route] || {};
      plan.approved = plan.approved || {};
      plan.approved[route] = { by: 'owner', at: new Date().toISOString() };
      fs.writeFileSync(path.join(repo, 'src', 'design-engine.plan.json'), `${JSON.stringify(plan, null, 2)}\n`);
      json(res, 200, { approved: plan.approved[route], plan: plan.pages[route] });
      return true;
    }
  }

  if (area === 'apply') {
    if (req.method === 'POST') {
      const body = await readBody(req);
      const site = getClientSite(projectId);
      const repoPath = String(body.repoPath || site?.repoPath || '').trim();
      const url = String(body.url || (site?.baseUrl ? new URL(body.route || '/ru/services', site.baseUrl).toString() : '')).trim();
      const route = String(body.route || '/ru/services');
      if (!repoPath || !url) { json(res, 400, { error: 'Нужны worktree и адрес страницы' }); return true; }
      if (!fs.existsSync(path.join(repoPath, 'src', 'app', 'globals.css'))) {
        json(res, 400, { error: `В ${repoPath} нет Next-приложения (src/app/globals.css)` });
        return true;
      }
      const brandSlug = body.brand || project.brand_id || 'sapun';
      const job = startJob('apply', async () => {
        const measures = libraryMeasures(brandSlug);
        const measured = await measurePageBlocks({ url, measures, locale: String(body.locale || 'ru') });
        const css = renderPlanCss({
          route,
          decisions: measured.decisions,
          source: `${brandSlug}: меры библиотеки ${measures.join('/')}em`,
        });
        if (!body.dryRun) writePlanToWorktree({ repoPath, css });
        return {
          route, url, repoPath,
          measures,
          decisions: measured.decisions.map((d) => ({
            selector: d.selector, role: d.role, chars: d.chars,
            current: d.current, chosen: d.chosen,
          })),
          css,
          written: !body.dryRun,
        };
      });
      json(res, 202, { jobId: job.id });
      return true;
    }
  }

  if (area === 'compare') {
    if (req.method === 'GET') {
      json(res, 200, { comparisons: listComparisons(projectId, 5) });
      return true;
    }
    if (req.method === 'POST') {
      const body = await readBody(req);
      const site = getClientSite(projectId);
      const beforeUrl = String(body.beforeUrl || (site?.baseUrl ? new URL('/ru/services', site.baseUrl).toString() : '')).trim();
      const afterUrl = String(body.afterUrl || '').trim();
      if (!afterUrl) { json(res, 400, { error: 'Укажите адрес исправленной страницы (worktree)' }); return true; }
      const job = startJob('compare', async () => {
        const result = await comparePages({
          projectId, beforeUrl, afterUrl,
          locale: String(body.locale || 'ru'),
          route: String(body.route || '/ru/services'),
          labelBefore: String(body.labelBefore || 'Исходная страница'),
          labelAfter: String(body.labelAfter || 'Исправленная страница (worktree)'),
        });
        saveComparison({ ...result, projectId });
        return result;
      });
      json(res, 202, { jobId: job.id });
      return true;
    }
  }

  if (area === 'composition') {
    if (req.method === 'GET' && !rest) {
      let content = [];
      try { content = listContent(project.brand_id || 'sapun'); } catch { content = []; }
      json(res, 200, { content, brands: listBrands(), site: getClientSite(projectId) });
      return true;
    }
    if (req.method === 'GET' && rest === '/plans') {
      const rows = listPlans(projectId);
      json(res, 200, {
        plans: rows.map((r) => ({
          ...r,
          previewUrl: r.previewPath ? `/media/layout/${path.basename(path.dirname(r.previewPath))}/preview.html` : '',
          compareUrl: r.previewPath ? `/media/layout/${path.basename(path.dirname(r.previewPath))}/compare.html` : '',
        })),
      });
      return true;
    }
    if (req.method === 'POST' && rest === '/preview') {
      const body = await readBody(req);
      const site = getClientSite(projectId);
      const contentId = String(body.contentId || 'services-ru');
      const beforeUrl = body.beforeUrl || (site?.baseUrl ? new URL(contentId === 'services-ru' ? '/ru/services' : '/', site.baseUrl).toString() : '');
      const job = startJob('composition', async () => buildComposition({
        projectId,
        brandSlug: body.brand || project.brand_id || 'sapun',
        contentId,
        beforeUrl,
        mode: body.mode === 'candidates' ? 'candidates' : 'approved',
      }));
      json(res, 202, { jobId: job.id });
      return true;
    }
  }

  return false;
}

export { jobs as engineJobs };
