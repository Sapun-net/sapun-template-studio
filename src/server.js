import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseBrief } from './brief.js';
import {
  createProject, listProjects, getProject, updateProject, upsertCandidates, getCandidate,
  saveSelection, saveLock, saveBuild, getBuild, saveReview, createRun, appendRunLog, finishRun,
  getSelection, exportBundle, getDb, pruneCandidates, setCandidatePreview, updateCandidate,
  getRuntime, listRuntimes, saveRuntime,
} from './db.js';
import { runSearch, ADAPTERS } from './search/index.js';
import { captureCandidates } from './screenshots.js';
import { resolveCandidatePreview } from './preview.js';
import { buildLockMarkdown } from './lock.js';
import { buildWorkspace } from './builder.js';
import { runFidelityReview } from './fidelity.js';
import { serveDir } from './static-preview.js';
import { describeRuntime, startRuntime, stopRuntime, restartRuntime, reconcileRuntimes, stopAllRuntimes } from './runtime.js';
import {
  DATA_DIR, ROOT, PUBLIC_DIR, DOWNLOAD_DIR, downloadFile, ensureDir, id, nowIso, sha256File, logStep,
} from './util.js';

const PORT = Number(process.env.PORT || 4123);
const HOST = process.env.HOST || '127.0.0.1';
const jobs = new Map();
const previewServers = new Map();
const MAX_BODY = 2 * 1024 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.md': 'text/markdown; charset=utf-8',
};

function json(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('Тело запроса слишком большое')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new Error('Некорректный JSON')); }
    });
    req.on('error', reject);
  });
}

function startJob(kind, title, fn, { onLogEntry } = {}) {
  const jobId = id('job');
  const job = { id: jobId, kind, title, status: 'running', log: [], result: null, error: '', started_at: nowIso(), finished_at: '' };
  jobs.set(jobId, job);
  (async () => {
    const log = (step, message, detail) => {
      if (message === undefined) { message = step; step = kind; }
      const entry = logStep(job.log, step, message, detail);
      if (job.log.length > 600) job.log.splice(0, job.log.length - 600);
      try { onLogEntry?.(entry); } catch { /* persistence must not break the job */ }
      return entry;
    };
    try {
      job.result = await fn(log);
      job.status = 'done';
    } catch (err) {
      job.status = 'error';
      job.error = err.message;
      log('error', err.message);
      console.error(`[job ${kind}]`, err);
    } finally {
      job.finished_at = nowIso();
    }
  })();
  return job;
}

function publicJob(job) {
  return { id: job.id, kind: job.kind, title: job.title, status: job.status, log: job.log, result: job.result, error: job.error, started_at: job.started_at, finished_at: job.finished_at };
}

async function fileResponse(res, file, { download = false } = {}) {
  const st = await fsp.stat(file).catch(() => null);
  if (!st || !st.isFile()) { json(res, 404, { error: 'Файл не найден' }); return; }
  res.writeHead(200, {
    'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'content-length': st.size,
    'cache-control': 'no-store',
    ...(download ? { 'content-disposition': `attachment; filename="${path.basename(file)}"` } : {}),
  });
  fs.createReadStream(file).pipe(res);
}

function safeJoin(base, urlPath) {
  const decoded = decodeURIComponent(urlPath);
  const file = path.resolve(base, `.${decoded}`);
  const rel = path.relative(path.resolve(base), file);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return file;
}

async function pinSource(candidate, log) {
  if (candidate.source === 'github') {
    if (!candidate.pinned_commit) throw new Error('У GitHub-кандидата не зафиксирован commit');
    return { pinnedCommit: candidate.pinned_commit, versionPin: `commit:${candidate.pinned_commit}` };
  }
  if (!candidate.download_url) throw new Error('Нет ссылки на скачивание для фиксации версии');
  log(`Фиксирую версию: скачиваю ${candidate.download_url}`);
  const ext = candidate.source === 'github' ? '.tar.gz' : '.zip';
  const file = path.join(DOWNLOAD_DIR, `pin-${candidate.id}${ext}`);
  const dl = await downloadFile(candidate.download_url, file, { timeout: 120000 });
  const sha = await sha256File(file);
  log(`Артефакт зафиксирован: sha256:${sha.slice(0, 24)}… (${(dl.bytes / 1024 / 1024).toFixed(1)} MB)`);
  return { pinnedCommit: '', versionPin: `sha256:${sha}` };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  const pathname = url.pathname;
  try {
    if (pathname === '/api/health') {
      json(res, 200, { ok: true, app: 'SAPUN Site Studio', version: '0.1.0', time: nowIso(), adapters: ADAPTERS.map((a) => ({ id: a.id, label: a.label })) });
      return;
    }

    if (pathname === '/api/projects' && req.method === 'GET') {
      json(res, 200, { projects: listProjects() });
      return;
    }

    if (pathname === '/api/projects' && req.method === 'POST') {
      const body = await readBody(req);
      const text = String(body.brief_text || '').trim();
      if (!text || text.length < 20) { json(res, 400, { error: 'Опишите задачу текстом (минимум 20 символов)' }); return; }
      const name = String(body.name || '').trim() || `Проект ${new Date().toLocaleDateString('ru-RU')}`;
      const brief = parseBrief(text);
      const project = createProject({ name, client: String(body.client || '').trim(), briefText: text, brief });
      json(res, 201, { project });
      return;
    }

    const projectMatch = pathname.match(/^\/api\/projects\/([^/]+)(\/.*)?$/);
    if (projectMatch) {
      const projectId = projectMatch[1];
      const rest = projectMatch[2] || '';
      const project = getProject(projectId);
      if (!project) { json(res, 404, { error: 'Проект не найден' }); return; }

      if (rest === '' && req.method === 'GET') { json(res, 200, { project }); return; }

      if (rest === '' && req.method === 'PATCH') {
        const body = await readBody(req);
        const fields = {};
        ['name', 'client'].forEach((k) => { if (body[k] !== undefined) fields[k] = String(body[k]); });
        if (body.brief_text !== undefined) {
          const text = String(body.brief_text).trim();
          if (text.length < 20) { json(res, 400, { error: 'Бриф слишком короткий' }); return; }
          fields.brief_text = text;
          fields.brief = parseBrief(text);
        }
        json(res, 200, { project: updateProject(projectId, fields) });
        return;
      }

      if (rest === '/search' && req.method === 'POST') {
        const runId = createRun(projectId, Object.fromEntries(ADAPTERS.map((a) => [a.id, a.label])));
        const job = startJob('search', `Поиск шаблонов: ${project.name}`, async (log) => {
          try {
            const result = await runSearch(project.brief, { log });
            const saved = upsertCandidates(projectId, result.candidates);
            const pruned = pruneCandidates(projectId, result.candidates.map((c) => `${c.source}::${c.source_key}`));
            finishRun(runId, { status: 'done', sources: result.sources });
            log('search', `Сохранено: добавлено ${saved.added}, обновлено ${saved.refreshed}, удалено устаревших ${pruned}, всего ${saved.total - pruned}`);
            return { runId, ...result, saved, pruned };
          } catch (err) {
            finishRun(runId, { status: 'error', sources: {} });
            throw err;
          }
        }, { onLogEntry: (entry) => appendRunLog(runId, entry) });
        json(res, 202, { jobId: job.id, runId });
        return;
      }

      const previewMatch = rest.match(/^\/candidates\/([^/]+)\/preview$/);
      if (previewMatch && req.method === 'POST') {
        const cid = previewMatch[1];
        const candidate = getCandidate(cid);
        if (!candidate || candidate.project_id !== projectId) { json(res, 404, { error: 'Кандидат не найден в проекте' }); return; }
        const body = await readBody(req);
        let url = String(body.url || '').trim();
        if (url && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(url)) {
          json(res, 400, { error: 'Local preview должен быть http://127.0.0.1:<port> или http://localhost:<port>' });
          return;
        }
        if (url) {
          try {
            const ping = await fetch(url, { signal: AbortSignal.timeout(6000), redirect: 'follow' });
            if (!ping.ok) throw new Error(`HTTP ${ping.status}`);
          } catch (err) {
            json(res, 409, { error: `Local preview недоступен: ${err.message}` });
            return;
          }
        }
        json(res, 200, { candidate: setCandidatePreview(cid, url, body.target_pages || null) });
        return;
      }

      const prepareMatch = rest.match(/^\/candidates\/([^/]+)\/prepare$/);
      if (prepareMatch && req.method === 'POST') {
        const cid = prepareMatch[1];
        const candidate = getCandidate(cid);
        if (!candidate || candidate.project_id !== projectId) { json(res, 404, { error: 'Кандидат не найден в проекте' }); return; }
        const job = startJob('prepare', `Подготовка просмотра: ${candidate.name}`, async (log) => {
          log(`Проверяю безопасный способ просмотра: ${candidate.name}`);
          const source = await resolveCandidatePreview(candidate, { log });
          const raw = {
            ...(candidate.raw || {}),
            preview_checked_at: nowIso(),
            preview_status: source.ok ? source.kind : (source.staticFallback ? 'static_fallback' : 'blocked'),
            preview_note: source.reason || '',
          };
          if (source.ok) {
            raw.demo_verified = source.kind === 'demo';
            raw.demo_note = '';
            raw.preview_url = source.url;
            if (source.kind === 'local') raw.local_preview_checked_at = nowIso();
            if (source.kind === 'demo' && source.url && source.url !== candidate.demo_url) raw.original_demo_url = candidate.demo_url;
          } else {
            raw.preview_url = '';
            raw.demo_verified = false;
            raw.demo_note = source.reason || 'Демо не подтверждено';
          }
          const fields = { raw_json: JSON.stringify(raw) };
          if (source.ok && source.kind === 'demo' && source.url) fields.demo_url = source.url;
          updateCandidate(cid, fields);
          if (!source.ok && !source.staticFallback) throw new Error(source.reason || 'Для этого кандидата нужна локальная сборка');
          log(source.staticFallback ? 'Публичное демо не принято; запускаю безопасную локальную статическую сборку' : `Источник просмотра принят: ${source.url}`);
          const results = await captureCandidates([cid], { log, forceStatic: Boolean(source.staticFallback) });
          log('prepare', `Готово снимков: ${results.reduce((sum, r) => sum + r.captured, 0)}`);
          return { results, preview: source, project: getProject(projectId) };
        });
        json(res, 202, { jobId: job.id });
        return;
      }

      if (rest === '/screenshots' && req.method === 'POST') {
        const body = await readBody(req);
        let ids = Array.isArray(body.candidateIds) ? body.candidateIds : [];
        if (body.all) ids = project.candidates.map((c) => c.id);
        ids = [...new Set(ids)].filter((cid) => project.candidates.some((c) => c.id === cid));
        if (!ids.length) { json(res, 400, { error: 'Выберите хотя бы один шаблон' }); return; }
        const unchecked = ids
          .map((cid) => getCandidate(cid))
          .filter((c) => c && !String(c.raw?.local_preview_url || '').trim() && c.demo_url && c.raw?.demo_verified !== true);
        if (unchecked.length) {
          json(res, 409, { error: `Сначала проверьте демо через «Подготовить просмотр»: ${unchecked.map((c) => c.name).join(', ')}` });
          return;
        }
        const job = startJob('screenshots', `Снимки шаблонов: ${ids.length}`, async (log) => {
          const results = await captureCandidates(ids, { log });
          log('screenshots', `Готово: ${results.reduce((s, r) => s + r.captured, 0)} снимков`);
          return { results, project: getProject(projectId) };
        });
        json(res, 202, { jobId: job.id });
        return;
      }

      if (rest === '/approve' && req.method === 'POST') {
        const body = await readBody(req);
        const candidate = getCandidate(String(body.candidateId || ''));
        if (!candidate || candidate.project_id !== projectId) { json(res, 404, { error: 'Кандидат не найден в проекте' }); return; }
        const shots = candidate.screenshots || [];
        const need = [1440, 390].every((w) => shots.some((s) => s.page === 'home' && s.width === w && s.status === 'captured'));
        if (!need) { json(res, 409, { error: 'Нельзя утвердить шаблон без реальных desktop и mobile снимков главной страницы. Сначала выполните «Снять снимки».' }); return; }
        const log = [];
        const pin = await pinSource(candidate, (m) => log.push(m));
        const manifest = shots.filter((s) => s.status === 'captured');
        const allowed = Array.isArray(body.allowed) && body.allowed.length ? body.allowed.map(String) : undefined;
        const selection = saveSelection({
          projectId,
          candidateId: candidate.id,
          pinnedCommit: pin.pinnedCommit,
          versionPin: pin.versionPin,
          license: candidate.license,
          licenseUrl: candidate.license_url,
          screenshotManifest: manifest,
          allowed,
          notes: String(body.notes || ''),
        });
        const lockMd = buildLockMarkdown({ project, candidate, selection, screenshots: manifest });
        saveLock({ projectId, selectionId: selection.id, contentMd: lockMd });
        json(res, 200, { selection, project: getProject(projectId), pin_log: log });
        return;
      }

      if (rest === '/runtime' && req.method === 'GET') {
        const buildId = url.searchParams.get('buildId') || project.builds?.[0]?.id;
        const build = buildId ? project.builds.find((b) => b.id === buildId) : project.builds?.[0];
        if (!build) { json(res, 404, { error: 'У проекта ещё нет собранной рабочей папки' }); return; }
        json(res, 200, { runtime: describeRuntime(build) });
        return;
      }

      if (rest === '/runtime/authorize' && req.method === 'POST') {
        const body = await readBody(req);
        const buildId = String(body.buildId || project.builds?.[0]?.id || '');
        const build = project.builds.find((b) => b.id === buildId);
        if (!build) { json(res, 404, { error: 'Сборка не найдена' }); return; }
        const descriptor = describeRuntime(build);
        if (!descriptor.supported) { json(res, 409, { error: descriptor.reason, runtime: descriptor }); return; }
        const runtime = saveRuntime({
          projectId,
          buildId: build.id,
          stack: descriptor.stack,
          status: 'READY',
          authorizedAt: nowIso(),
          logs: getRuntime(build.id)?.logs || [],
        });
        json(res, 200, { runtime: describeRuntime(build), saved: runtime });
        return;
      }

      if (rest === '/runtime/start' && req.method === 'POST') {
        const body = await readBody(req);
        const buildId = String(body.buildId || project.builds?.[0]?.id || '');
        const build = project.builds.find((b) => b.id === buildId);
        if (!build) { json(res, 404, { error: 'Сборка не найдена' }); return; }
        const descriptor = describeRuntime(build);
        if (!descriptor.supported) { json(res, 409, { error: descriptor.reason, runtime: descriptor }); return; }
        const existing = getRuntime(build.id);
        if (!existing?.authorized_at && !body.authorized) {
          json(res, 409, {
            error: 'Нужно однократное разрешение на запуск зависимостей и скриптов выбранного шаблона.',
            requiresAuthorization: true,
            runtime: descriptor,
          });
          return;
        }
        const job = startJob('runtime', `Запуск локального сайта: ${project.name}`, async (log) => {
          const runtime = await startRuntime(build, {
            authorized: Boolean(body.authorized) || Boolean(existing?.authorized_at),
            onLog: (entry) => log(entry.message),
          });
          log('runtime', runtime.status === 'RUNNING' ? `Сайт работает: ${runtime.url}` : `Статус: ${runtime.status}`);
          return { runtime };
        });
        json(res, 202, { jobId: job.id });
        return;
      }

      if (rest === '/runtime/stop' && req.method === 'POST') {
        const body = await readBody(req);
        const buildId = String(body.buildId || project.builds?.[0]?.id || '');
        const build = project.builds.find((b) => b.id === buildId);
        if (!build) { json(res, 404, { error: 'Сборка не найдена' }); return; }
        const runtime = await stopRuntime(build);
        json(res, 200, { runtime });
        return;
      }

      if (rest === '/runtime/restart' && req.method === 'POST') {
        const body = await readBody(req);
        const buildId = String(body.buildId || project.builds?.[0]?.id || '');
        const build = project.builds.find((b) => b.id === buildId);
        if (!build) { json(res, 404, { error: 'Сборка не найдена' }); return; }
        const descriptor = describeRuntime(build);
        if (!descriptor.supported) { json(res, 409, { error: descriptor.reason, runtime: descriptor }); return; }
        if (!getRuntime(build.id)?.authorized_at) { json(res, 409, { error: 'Сначала разрешите запуск проекта', requiresAuthorization: true, runtime: descriptor }); return; }
        const job = startJob('runtime', `Перезапуск локального сайта: ${project.name}`, async (log) => {
          const runtime = await restartRuntime(build, { onLog: (entry) => log(entry.message) });
          log('runtime', runtime.status === 'RUNNING' ? `Сайт снова работает: ${runtime.url}` : `Статус: ${runtime.status}`);
          return { runtime };
        });
        json(res, 202, { jobId: job.id });
        return;
      }

      if (rest === '/build' && req.method === 'POST') {
        const selection = getSelection(projectId);
        if (!selection) { json(res, 409, { error: 'Сначала утвердите шаблон' }); return; }
        const job = startJob('build', `Сборка проекта: ${project.name}`, async (log) => {
          const built = await buildWorkspace({ project: getProject(projectId), selection, log });
          const build = saveBuild({
            projectId,
            selectionId: selection.id,
            workspacePath: built.workspacePath,
            status: 'READY',
            handoffMd: built.handoff,
            meta: { ...built.meta, build_id: built.buildId },
          });
          log('build', `Проект создан: ${built.workspacePath}`);
          return { build, workspace: built.workspacePath };
        });
        json(res, 202, { jobId: job.id });
        return;
      }

      if (rest === '/review' && req.method === 'POST') {
        const body = await readBody(req);
        const build = getBuild(String(body.buildId || project.builds[0]?.id || ''));
        if (!build || build.project_id !== projectId) { json(res, 404, { error: 'Сборка не найдена' }); return; }
        const selection = getSelection(projectId);
        if (!selection) { json(res, 409, { error: 'Нет утверждённого шаблона' }); return; }
        const job = startJob('review', `Visual Fidelity Review: ${project.name}`, async (log) => {
          const review = await runFidelityReview({ project: getProject(projectId), selection, build, log });
          const saved = saveReview({ projectId, buildId: build.id, status: review.status, report: review });
          log('review', `Результат: ${review.status}`);
          return { review: saved };
        });
        json(res, 202, { jobId: job.id });
        return;
      }

      if (rest === '/export' && req.method === 'GET') {
        const bundle = exportBundle(projectId);
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': `attachment; filename="sapun-studio-${projectId}.json"`,
          'cache-control': 'no-store',
        });
        res.end(JSON.stringify(bundle, null, 2));
        return;
      }
    }

    if (pathname.startsWith('/api/jobs/') && req.method === 'GET') {
      const job = jobs.get(pathname.split('/').pop());
      if (!job) { json(res, 404, { error: 'Задача не найдена' }); return; }
      json(res, 200, { job: publicJob(job) });
      return;
    }

    if (pathname === '/api/adapters') {
      json(res, 200, { adapters: ADAPTERS.map((a) => ({ id: a.id, label: a.label, description: a.description })) });
      return;
    }

    if (pathname.startsWith('/site/')) {
      const buildId = pathname.split('/')[2];
      const build = getBuild(buildId);
      if (!build?.meta?.site_dir) { json(res, 404, { error: 'Сборка не найдена' }); return; }
      const runtime = getRuntime(buildId);
      if (runtime?.status === 'RUNNING' && runtime.url) {
        const suffix = pathname.replace(new RegExp(`^/site/${buildId}`), '') || '/';
        res.writeHead(302, { location: `${runtime.url}${suffix}${url.search}` });
        res.end();
        return;
      }
      if (build.meta.static_root) {
        let entry = previewServers.get(buildId);
        if (!entry) {
          entry = await serveDir(build.meta.site_dir);
          previewServers.set(buildId, entry);
        }
        const suffix = pathname.replace(new RegExp(`^/site/${buildId}`), '') || '/';
        res.writeHead(302, { location: `${entry.url}${suffix}${url.search}` });
        res.end();
        return;
      }
      json(res, 409, { error: 'Локальный сайт ещё не запущен. Нажмите «Запустить проект» на вкладке «Проект».' });
      return;
    }

    if (pathname.startsWith('/media/')) {
      const file = safeJoin(path.join(DATA_DIR, 'media'), pathname.slice('/media'.length));
      if (!file) { json(res, 400, { error: 'Некорректный путь' }); return; }
      await fileResponse(res, file);
      return;
    }

    if (pathname === '/' || pathname === '/index.html') {
      await fileResponse(res, path.join(PUBLIC_DIR, 'index.html'));
      return;
    }
    if (pathname === '/app.js' || pathname === '/styles.css' || pathname === '/favicon.svg') {
      await fileResponse(res, path.join(PUBLIC_DIR, pathname.slice(1)));
      return;
    }

    json(res, 404, { error: 'Не найдено' });
  } catch (err) {
    console.error(err);
    json(res, 500, { error: err.message });
  }
});

getDb();
reconcileRuntimes(listRuntimes()).catch((err) => console.error('[runtime reconcile]', err));
server.listen(PORT, HOST, () => {
  console.log(`SAPUN Site Studio: http://${HOST}:${PORT}`);
  console.log(`Данные: ${path.join(ROOT, 'data')}`);
});

async function shutdown() {
  try { await stopAllRuntimes(); } catch { /* best effort */ }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
