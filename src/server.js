import http from 'node:http';
import { spawn } from 'node:child_process';
import { reserveAttempt, getAttempt, finishAttempt, runView, requestAttemptStop, readEvents, recordEvent, setAttemptActivity,
  ownershipEvidence, claimStaleAttempt, adoptLegacyAttempt, releaseAttemptManually, WORKER_TIMEOUT_MS } from './agent-state.js';
import { approvedPlanSteps } from './plan-tracking.js';
import { finalizeExecution } from './execution-finalize.js';
import { planProtectedConflicts, getProposals, getProposal, decideProposal, applyProposal, PROTECTED_ERROR, PROTECTED_DESCRIPTION } from './protected-files.js';
import { pidAlive, workerAlive, worktreeProcesses, verifyLegacyQuiescent, hermesSessionsEnded, legacySessionIds } from './agent-quiescence.js';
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
  getProjectRepo, saveProjectRepo, updateProjectRepo,
  getProjectTasks, getProjectTask, createProjectTask, updateProjectTask,
  getAgentRuns, getAgentRun, createAgentRun, updateAgentRun,
  getAgentCapabilities, saveAgentCapabilities, getReleases, saveRelease,
  getProjectPermissions, saveProjectPermissions,
} from './db.js';
import { runSearch, ADAPTERS } from './search/index.js';
import { captureCandidates } from './screenshots.js';
import { resolveCandidatePreview } from './preview.js';
import { buildLockMarkdown } from './lock.js';
import { buildWorkspace } from './builder.js';
import { runFidelityReview } from './fidelity.js';
import { serveDir } from './static-preview.js';
import { describeRuntime, startRuntime, stopRuntime, restartRuntime, reconcileRuntimes, stopAllRuntimes } from './runtime.js';
import { discoverRunners, validateSelection, validateVisionSelection, controlledHermesCommand } from './agent-runner.js';
import { inspectRepo, ensureProjectMemory, readProjectMemory, buildAgentContext, recordReleaseMemory } from './project-memory.js';
import { statusWorktree, integrateWorktree } from './worktree.js';
import { startWorktreePreview, stopWorktreePreview, getWorktreePreview, listWorktreePreviews, stopAllWorktreePreviews } from './worktree-preview.js';
import {
  addTaskAttachment, updateTaskAttachmentComment, removeTaskAttachment, readTaskAttachment,
  resolveVisionAttachments, attachmentApiUrl,
  MAX_ATTACHMENT_BYTES,
} from './attachments.js';
import {
  DATA_DIR, PUBLIC_DIR, DOWNLOAD_DIR, downloadFile, ensureDir, id, nowIso, sha256File, logStep, execFileP,
} from './util.js';
import { handleEngineApi } from './engine/api.js';

const PORT = Number(process.env.PORT || 4123);
const HOST = process.env.HOST || '127.0.0.1';
const jobs = new Map();
const previewServers = new Map();
const MAX_BODY = 2 * 1024 * 1024;
const MAX_ATTACHMENT_BODY = Math.ceil(MAX_ATTACHMENT_BYTES * 1.4) + 64 * 1024;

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

function readBody(req, maxBytes = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) { reject(new Error('Тело запроса слишком большое')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new Error('Некорректный JSON')); }
    });
    req.on('error', reject);
  });
}

async function resolveSafeRunWorktree(run, repo) {
  if (!run?.worktree) throw new Error('У запуска нет сохранённого worktree');
  if (!repo?.repo_path) throw new Error('Source repository проекта не привязан');
  const worktree = path.resolve(String(run.worktree));
  const root = path.resolve(DATA_DIR, 'worktrees');
  const relative = path.relative(root, worktree);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Worktree находится вне разрешённого каталога Studio');
  }
  const stat = await fsp.lstat(worktree).catch(() => null);
  if (!stat?.isDirectory() || stat.isSymbolicLink()) throw new Error('Сохранённый worktree недоступен');
  const realWorktree = await fsp.realpath(worktree);
  const realRoot = await fsp.realpath(root);
  const realRelative = path.relative(realRoot, realWorktree);
  if (!realRelative || realRelative.startsWith('..') || path.isAbsolute(realRelative)) {
    throw new Error('Worktree находится вне разрешённого каталога Studio');
  }
  const top = (await execFileP('git', ['-C', realWorktree, 'rev-parse', '--show-toplevel'], { timeout: 10_000 })).stdout.trim();
  if (path.resolve(top) !== realWorktree) throw new Error('Worktree не является корнем Git-дерева');
  const commonRaw = (await execFileP('git', ['-C', realWorktree, 'rev-parse', '--git-common-dir'], { timeout: 10_000 })).stdout.trim();
  const common = path.resolve(realWorktree, commonRaw);
  const expected = await fsp.realpath(path.resolve(repo.repo_path, '.git')).catch(() => '');
  const actual = await fsp.realpath(common).catch(() => '');
  if (!expected || actual !== expected) throw new Error('Worktree не связан с source-репозиторием проекта');
  return realWorktree;
}

async function inspectRunWorktree(run, projectId) {
  const repo = getProjectRepo(projectId);
  const worktree = await resolveSafeRunWorktree(run, repo);
  const state = await statusWorktree(worktree, run.base_sha || '');
  const [unstaged, staged] = await Promise.all([
    execFileP('git', ['-C', worktree, 'diff', '--no-ext-diff', '--find-renames', '--unified=3'], { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 }).then((r) => r.stdout).catch(() => ''),
    execFileP('git', ['-C', worktree, 'diff', '--cached', '--no-ext-diff', '--find-renames', '--unified=3'], { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 }).then((r) => r.stdout).catch(() => ''),
  ]);
  const diff = [unstaged, staged].filter(Boolean).join('\n');
  return {
    runId: run.id,
    readOnly: true,
    hasChanges: state.files.length > 0,
    files: state.files,
    worktreeChanges: state.worktreeChanges,
    head: state.head,
    baseHead: state.baseHead,
    diffStat: state.diffStat,
    diff: diff.slice(0, 300_000),
    truncated: diff.length > 300_000,
  };
}

// Runs that never tracked steps still show the whole approved plan; nothing in it is marked as done.
function withPlan(view) {
  if (view.progress?.planSteps?.length) return view;
  const plan = getProjectTask(view.task_id)?.plan_md;
  if (!plan || String(view.phase || '').toLowerCase() !== 'execute') return view;
  const planSteps = approvedPlanSteps(plan).map((step) => (step.state === 'pending' ? { ...step, state: 'manual' } : step));
  return { ...view, progress: { ...view.progress, planSteps } };
}

// Protected template files: conflicts in the plan, owner proposals and whether a saved result can be rechecked without AI.
function withProtected(view) {
  const task = getProjectTask(view.task_id);
  const plan = task?.plan_md || (['PLANNED', 'APPROVED'].includes(view.status) ? view.result_md : '');
  const rejectedByGuard = view.status === 'ERROR' && String(view.phase || '').toLowerCase() === 'execute'
    && (view.progress?.lastErrorCode === 'PROTECTED_FILE' || PROTECTED_ERROR.test(view.error || view.progress?.lastError || ''));
  return { ...view, protected: {
    paths: PROTECTED_DESCRIPTION, conflicts: planProtectedConflicts(plan), proposals: getProposals(view.id),
    canRecheck: rejectedByGuard && view.recovery?.canResume === true && task?.status === 'APPROVED' && Boolean(view.worktree),
  } };
}

const decorateRun = (view) => withProtected(withPlan(view));

function runSnapshot(runId) {
  const run = getAgentRun(runId);
  return { run: decorateRun(runView(run)), task: getProjectTask(run.task_id), preview: getWorktreePreview(runId) };
}

function launchAgentAttempt(res, run, options, payload) {
  let attemptId;
  try { attemptId = reserveAttempt(run, options); }
  catch (error) {
    if (run.status === 'QUEUED') updateAgentRun(run.id, { status: 'ERROR', error: error.message, finished_at: nowIso() });
    json(res, 409, { error: error.message }); return;
  }
  const child = spawn(process.execPath, [fileURLToPath(new URL('./agent-worker.js', import.meta.url))], {
    detached: true, stdio: ['pipe', 'ignore', 'ignore'],
  });
  child.once('error', (error) => {
    updateAgentRun(run.id, { status: 'ERROR', error: 'Не удалось запустить исполнитель Studio.', finished_at: nowIso() });
    finishAttempt(attemptId, 'error', { error: error.message });
  });
  child.stdin.on('error', () => { /* an unclaimed attempt remains visible and fenced */ });
  child.stdin.end(JSON.stringify({ ...payload, attemptId, resumed: Boolean(options.resume) }));
  child.unref();
  json(res, 202, { ...runSnapshot(run.id), jobId: attemptId, runId: run.id, taskId: run.task_id });
}

const recoveryChecks = new Set();
const rechecking = new Set();

async function recoverAgentAttempt(run, attempt, stop) {
  if (recoveryChecks.has(attempt.id)) return;
  recoveryChecks.add(attempt.id);
  try {
    const { command, args, env } = controlledHermesCommand([
      '--inspect-session', attempt.metrics.sessionId, '--admission', attempt.metrics.admissionId,
      ...(stop ? ['--stop'] : []),
    ]);
    const { stdout } = await execFileP(command, args, { env, timeout: 26_000, maxBuffer: 256 * 1024 });
    const terminal = stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line))
      .find((event) => event.type === 'settled' && event.confirmed === true);
    if (!terminal) throw new Error('No matching terminal receipt');
    let files = [];
    if (run.phase === 'execute' && run.worktree) {
      const worktree = await resolveSafeRunWorktree(run, getProjectRepo(run.project_id));
      files = (await statusWorktree(worktree, run.base_sha || '')).files;
    }
    const stopped = terminal.outcome === 'cancelled';
    const message = stopped ? 'Hermes подтвердил остановку после восстановления связи.'
      : 'Hermes подтвердил завершение предыдущей попытки. Изменения доступны для проверки.';
    const db = getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      if (getAttempt(attempt.id)?.outcome !== 'unknown') { db.exec('ROLLBACK'); return; }
      updateAgentRun(run.id, { status: stopped ? 'STOPPED' : 'ERROR', error: message, pid: 0, finished_at: nowIso(),
        changed_files_json: files, progress_json: { ...run.progress, changedCount: files.length } });
      if (run.phase === 'execute') updateProjectTask(run.task_id, { status: 'APPROVED', changed_files_json: files });
      setAttemptActivity(attempt.id, null, { signal: true, metrics: { settlementConfirmed: true } });
      finishAttempt(attempt.id, stopped ? 'stopped' : 'error', { error: stopped ? '' : message,
        receiptTokens: { input: terminal.metrics?.input, output: terminal.metrics?.output } });
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  } catch {
    recordEvent(attempt.id, 'status', 'Hermes пока не подтвердил завершение этой попытки.');
  } finally { recoveryChecks.delete(attempt.id); }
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

  /* Защита управляющего API от сторонних браузерных запросов.
     Мало убрать CORS: запрос с чужого origin всё равно выполнится на сервере.
     Поэтому мутации принимаются только same-origin, с JSON-телом и локальным Host. */
  const mutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
  if (pathname.startsWith('/api/')) {
    const host = String(req.headers.host || '');
    const localHost = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host);
    const origin = req.headers.origin;
    const site = req.headers['sec-fetch-site'];
    const sameOrigin = !origin || origin === `http://${host}`;
    const sameSite = !site || site === 'same-origin' || site === 'none';
    if (!localHost || !sameOrigin || !sameSite) {
      json(res, 403, { error: 'Запрос отклонён: управляющий API доступен только из самой студии' });
      return;
    }
    if (mutating) {
      const type = String(req.headers['content-type'] || '');
      if (!type.includes('application/json')) {
        json(res, 415, { error: 'Изменяющие запросы принимаются только с application/json' });
        return;
      }
    }
  }
  try {
    if (pathname === '/api/health') {
      json(res, 200, { ok: true, app: 'SAPUN Site Studio', version: '0.1.0', time: nowIso(), adapters: ADAPTERS.map((a) => ({ id: a.id, label: a.label })) });
      return;
    }

    // Design Engine subsystem: /api/projects/:id/{site,inspector,baseline,composition}, /api/engine/*, /api/library/*
    if (await handleEngineApi({ req, res, pathname, searchParams: url.searchParams, json, readBody })) return;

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

      if (rest === '/repo' && req.method === 'GET') {
        const repo = getProjectRepo(projectId);
        let memory = null;
        if (repo?.repo_path) memory = await readProjectMemory(repo.repo_path).catch((err) => ({ error: err.message }));
        json(res, 200, { repo, memory });
        return;
      }

      if (rest === '/repo' && req.method === 'POST') {
        const body = await readBody(req);
        const repoPath = String(body.repoPath || '').trim();
        if (!repoPath) { json(res, 400, { error: 'Укажите абсолютный путь к Git-репозиторию' }); return; }
        try {
          const state = await inspectRepo(repoPath);
          const repo = saveProjectRepo({
            projectId, repoPath: state.path, remoteUrl: state.remote, branch: state.branch,
            headSha: state.head, status: state.dirty ? 'linked_dirty' : 'linked',
            lastCheckedAt: nowIso(),
          });
          json(res, 200, { repo, state });
        } catch (err) {
          json(res, 409, { error: err.message });
        }
        return;
      }

      if (rest === '/memory' && req.method === 'GET') {
        const repo = getProjectRepo(projectId);
        if (!repo?.repo_path) { json(res, 200, { repo: null, memory: null, message: 'Source repository не привязан' }); return; }
        try {
          const memory = await readProjectMemory(repo.repo_path);
          json(res, 200, { repo, memory });
        } catch (err) { json(res, 409, { error: err.message, repo }); }
        return;
      }

      if (rest === '/memory/init' && req.method === 'POST') {
        const repo = getProjectRepo(projectId);
        if (!repo?.repo_path) { json(res, 409, { error: 'Сначала привяжите source repository' }); return; }
        try {
          const result = await ensureProjectMemory({ project, repoPath: repo.repo_path, commit: true });
          const state = await inspectRepo(repo.repo_path);
          const updated = updateProjectRepo(projectId, {
            head_sha: state.head, branch: state.branch, memory_initialized_at: nowIso(),
            status: state.dirty ? 'linked_dirty' : 'linked', error: '',
          });
          const memory = await readProjectMemory(repo.repo_path);
          json(res, 200, { repo: updated, memory, initialized: result });
        } catch (err) { json(res, 409, { error: err.message }); }
        return;
      }

      if (rest === '/permissions' && req.method === 'GET') {
        json(res, 200, { permissions: getProjectPermissions(projectId) });
        return;
      }

      if (rest === '/permissions' && req.method === 'PATCH') {
        const body = await readBody(req);
        const permissions = saveProjectPermissions(projectId, {
          allow_production: body.allow_production,
          allow_deploy: body.allow_deploy,
          allow_other_repos: body.allow_other_repos,
          notes: body.notes,
        });
        json(res, 200, { permissions, project: getProject(projectId) });
        return;
      }

      if (rest === '/tasks' && req.method === 'GET') {
        json(res, 200, { tasks: getProjectTasks(projectId) });
        return;
      }

      if (rest === '/tasks' && req.method === 'POST') {
        const body = await readBody(req);
        const description = String(body.description || '').trim();
        if (!description) { json(res, 400, { error: 'Опишите задачу' }); return; }
        const task = createProjectTask({
          projectId,
          title: String(body.title || '').trim(),
          description,
          type: String(body.type || 'improvement'),
          priority: String(body.priority || 'normal'),
          attachments: [],
        });
        json(res, 201, { task, project: getProject(projectId) });
        return;
      }

      const taskAttachmentsMatch = rest.match(/^\/tasks\/([^/]+)\/attachments$/);
      if (taskAttachmentsMatch && req.method === 'POST') {
        const task = getProjectTask(taskAttachmentsMatch[1]);
        if (!task || task.project_id !== projectId) { json(res, 404, { error: 'Задача не найдена' }); return; }
        const body = await readBody(req, MAX_ATTACHMENT_BODY);
        try {
          const saved = await addTaskAttachment({
            projectId, taskId: task.id, task,
            fileName: body.fileName,
            mimeType: body.mimeType,
            dataBase64: body.dataBase64,
            comment: body.comment,
          });
          const updated = updateProjectTask(task.id, { attachment_json: saved.attachments });
          json(res, 201, {
            task: updated,
            attachment: { ...saved.attachment, url: attachmentApiUrl(projectId, task.id, saved.attachment.id) },
          });
        } catch (err) {
          const code = ['ATTACHMENT_LIMIT', 'ATTACHMENT_TYPE', 'ATTACHMENT_MIME', 'ATTACHMENT_TOO_LARGE', 'ATTACHMENT_EMPTY', 'ATTACHMENT_BASE64', 'ATTACHMENT_HEIC'].includes(err.code) ? 400 : 409;
          json(res, code, { error: err.message });
        }
        return;
      }

      const taskAttachmentMatch = rest.match(/^\/tasks\/([^/]+)\/attachments\/([^/]+)$/);
      if (taskAttachmentMatch) {
        const task = getProjectTask(taskAttachmentMatch[1]);
        if (!task || task.project_id !== projectId) { json(res, 404, { error: 'Задача не найдена' }); return; }
        const attachmentId = taskAttachmentMatch[2];
        if (req.method === 'GET') {
          try {
            const { attachment, file, size } = await readTaskAttachment({ projectId, taskId: task.id, task, attachmentId });
            const fallback = String(attachment.name || 'screenshot').replace(/[^\x20-\x7e]/g, '_').replace(/["\\\r\n]/g, '_');
            res.writeHead(200, {
              'content-type': attachment.mime,
              'content-length': size,
              'cache-control': 'private, max-age=60',
              'x-content-type-options': 'nosniff',
              'content-disposition': `inline; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(attachment.name)}`,
            });
            fs.createReadStream(file).pipe(res);
          } catch (err) { json(res, 404, { error: err.message }); }
          return;
        }
        if (req.method === 'PATCH') {
          const body = await readBody(req);
          try {
            const updatedAttachment = await updateTaskAttachmentComment({ task, attachmentId, comment: body.comment });
            const updated = updateProjectTask(task.id, { attachment_json: updatedAttachment.attachments });
            json(res, 200, {
              task: updated,
              attachment: { ...updatedAttachment.attachment, url: attachmentApiUrl(projectId, task.id, attachmentId) },
            });
          } catch (err) { json(res, 404, { error: err.message }); }
          return;
        }
        if (req.method === 'DELETE') {
          try {
            const removed = await removeTaskAttachment({ projectId, taskId: task.id, task, attachmentId });
            const updated = updateProjectTask(task.id, { attachment_json: removed.attachments });
            json(res, 200, { task: updated, removed: removed.removed });
          } catch (err) { json(res, err.code === 'ATTACHMENT_NOT_FOUND' ? 404 : 409, { error: err.message }); }
          return;
        }
      }

      const taskMatch = rest.match(/^\/tasks\/([^/]+)$/);
      if (taskMatch && req.method === 'PATCH') {
        const task = getProjectTask(taskMatch[1]);
        if (!task || task.project_id !== projectId) { json(res, 404, { error: 'Задача не найдена' }); return; }
        const body = await readBody(req);
        const fields = {};
        for (const key of ['title', 'description', 'type', 'priority', 'status']) {
          if (body[key] !== undefined) fields[key] = String(body[key]);
        }
        const linkedRun = task.agent_run_id ? getAgentRun(task.agent_run_id) : null;
        if (fields.status && linkedRun && runView(linkedRun, { events: false }).active) {
          json(res, 409, { error: 'Статус задачи определяется текущей попыткой агента.' }); return;
        }
        if (fields.status === 'APPROVED') {
          if (!task.plan_md) { json(res, 409, { error: 'Сначала подготовьте план' }); return; }
          if (task.agent_run_id) updateAgentRun(task.agent_run_id, { status: 'APPROVED', phase: 'approved' });
        }
        if (fields.status === 'ACCEPTED') {
          if (task.status !== 'REVIEW') { json(res, 409, { error: 'Одобрить можно только результат на review' }); return; }
          const run = task.agent_run_id ? getAgentRun(task.agent_run_id) : null;
          if (!run?.worktree || !run.commit_sha) { json(res, 409, { error: 'У результата нет worktree/commit для последующей интеграции' }); return; }
          const acceptedAt = nowIso();
          updateAgentRun(run.id, { status: 'ACCEPTED', phase: 'accepted', accepted_at: acceptedAt });
          const updated = updateProjectTask(task.id, { status: 'ACCEPTED', accepted_at: acceptedAt });
          json(res, 200, { task: updated, project: getProject(projectId) });
          return;
        }
        if (fields.status === 'COMPLETED') {
          json(res, 409, { error: 'Одобрение не является интеграцией. Используйте POST /tasks/:id/apply после отдельного подтверждения.' });
          return;
        }
        if (fields.status === 'RELEASED') {
          json(res, 409, { error: 'Статус RELEASED фиксируется только через подтверждённый релиз с SHA и URL.' });
          return;
        }
        json(res, 200, { task: updateProjectTask(task.id, fields), project: getProject(projectId) });
        return;
      }

      const applyMatch = rest.match(/^\/tasks\/([^/]+)\/apply$/);
      if (applyMatch && req.method === 'POST') {
        const task = getProjectTask(applyMatch[1]);
        if (!task || task.project_id !== projectId) { json(res, 404, { error: 'Задача не найдена' }); return; }
        if (task.status !== 'ACCEPTED') { json(res, 409, { error: 'Сначала одобрите результат: статус задачи должен быть ACCEPTED' }); return; }
        const run = task.agent_run_id ? getAgentRun(task.agent_run_id) : null;
        if (!run || run.status !== 'ACCEPTED' || !run.worktree || !run.commit_sha) {
          json(res, 409, { error: 'Нет одобренного worktree/commit для интеграции' }); return;
        }
        if (!run.base_sha) {
          json(res, 409, { error: 'Не зафиксирован base HEAD AI-ветки; безопасное применение невозможно. Перезапустите задачу на актуальном source HEAD.' }); return;
        }
        const repo = getProjectRepo(projectId);
        if (!repo?.repo_path) { json(res, 409, { error: 'Source repository не привязан' }); return; }
        try {
          const integration = await integrateWorktree({
            repoPath: repo.repo_path, worktree: run.worktree, commitSha: run.commit_sha,
            baseHead: run.base_sha, files: run.changed_files || [], message: `studio: integrate ${task.title}`,
          });
          let memoryResult;
          try {
            memoryResult = await updateMemoryAfterTask({
              repoPath: repo.repo_path, project: getProject(projectId),
              task: { ...task, status: 'COMPLETED' },
              run: { ...run, commit_sha: integration.appliedSha, branch: task.branch || run.branch },
              changedFiles: integration.files, commitSha: integration.appliedSha,
              summary: `Код интегрирован в source отдельным owner-действием. Applied commit: ${integration.appliedSha}.`,
            });
          } catch (memoryErr) {
            const dirtyState = await inspectRepo(repo.repo_path);
            updateProjectRepo(projectId, { head_sha: integration.appliedSha, status: dirtyState.dirty ? 'linked_dirty' : 'linked', last_checked_at: nowIso() });
            updateAgentRun(run.id, {
              status: 'COMPLETED', phase: 'integrated', applied_sha: integration.appliedSha,
              source_head: integration.appliedSha, finished_at: nowIso(),
            });
            const appliedTask = updateProjectTask(task.id, {
              status: 'COMPLETED', applied_sha: integration.appliedSha, source_head: integration.appliedSha,
              changed_files_json: integration.changedFiles,
            });
            json(res, 200, {
              task: appliedTask, run: getAgentRun(run.id), project: getProject(projectId),
              integration: { appliedSha: integration.appliedSha, sourceHead: integration.appliedSha, changedFiles: integration.changedFiles },
              memoryWarning: `Код применён, но source-память не закоммичена: ${memoryErr.message}`,
            });
            return;
          }
          const state = await inspectRepo(repo.repo_path);
          const sourceHead = memoryResult.commitSha || state.head;
          updateProjectRepo(projectId, { head_sha: sourceHead, status: state.dirty ? 'linked_dirty' : 'linked', last_checked_at: nowIso() });
          updateAgentRun(run.id, {
            status: 'COMPLETED', phase: 'integrated', applied_sha: integration.appliedSha,
            source_head: sourceHead, finished_at: nowIso(),
          });
          const updated = updateProjectTask(task.id, {
            status: 'COMPLETED', applied_sha: integration.appliedSha, source_head: sourceHead,
            changed_files_json: integration.changedFiles,
          });
          json(res, 200, {
            task: updated, run: getAgentRun(run.id), project: getProject(projectId),
            integration: { appliedSha: integration.appliedSha, sourceHead, changedFiles: integration.changedFiles },
          });
        } catch (err) {
          json(res, 409, { error: `Интеграция не выполнена: ${err.message}` });
        }
        return;
      }

      if (rest === '/agent' && req.method === 'GET') {
        const cached = getAgentCapabilities('hermes');
        const runs = getAgentRuns(projectId).map((run) => decorateRun(runView(run, { events: false })));
        const watching = runs.some((run) => run.active);
        const runners = watching && cached?.payload ? [cached.payload] : await discoverRunners();
        const hermes = runners.find((r) => r.id === 'hermes');
        if (!watching && hermes?.connected) saveAgentCapabilities('hermes', hermes);
        json(res, 200, {
          runners,
          cached_at: cached?.fetched_at || '',
          repo: getProjectRepo(projectId),
          tasks: getProjectTasks(projectId),
          runs,
          previews: Object.fromEntries(runs.map((r) => [r.id, getWorktreePreview(r.id)])),
        });
        return;
      }

      if (rest === '/agent/discover' && req.method === 'POST') {
        const runners = await discoverRunners({ refresh: true });
        const hermes = runners.find((r) => r.id === 'hermes');
        if (hermes) saveAgentCapabilities('hermes', hermes, hermes.error || '');
        json(res, 200, { runners, discovered_at: nowIso() });
        return;
      }

      if (rest === '/agent/plan' && req.method === 'POST') {
        const body = await readBody(req);
        const repo = getProjectRepo(projectId);
        if (!repo?.repo_path) { json(res, 409, { error: 'Сначала привяжите Git-репозиторий проекта во вкладке «Память»' }); return; }
        const active = getDb().prepare(`SELECT id FROM agent_runs WHERE project_id = ?
          AND status IN ('PLANNING','EXECUTING','STOPPING','UNCONFIRMED') LIMIT 1`).get(projectId);
        if (active) { json(res, 409, { error: `Уже выполняется run ${active.id}; дождитесь завершения или остановите его` }); return; }
        const runners = await discoverRunners();
        const hermes = runners.find((r) => r.id === 'hermes');
        let selectedModel;
        try {
          selectedModel = validateSelection(hermes, { model: String(body.model || ''), effort: String(body.effort || '') });
        } catch (err) { json(res, 409, { error: err.message, runners }); return; }
        let task = body.taskId ? getProjectTask(String(body.taskId)) : null;
        if (task && task.project_id !== projectId) { json(res, 404, { error: 'Задача не найдена' }); return; }
        if (task) {
          const editedDescription = String(body.description || '').trim();
          if (editedDescription && editedDescription !== task.description) {
            task = updateProjectTask(task.id, { description: editedDescription });
          }
        }
        if (!task) {
          const description = String(body.description || '').trim();
          if (!description) { json(res, 400, { error: 'Опишите задачу для плана' }); return; }
          task = createProjectTask({
            projectId, title: String(body.title || '').trim(), description,
            type: String(body.type || 'improvement'), priority: String(body.priority || 'normal'),
          });
        }
        const visionAttachments = await resolveVisionAttachments({ projectId, taskId: task.id, task });
        const missingImages = visionAttachments.filter((a) => a.missing);
        if (missingImages.length) {
          json(res, 409, { error: `Недоступны вложения: ${missingImages.map((a) => a.name).join(', ')}. План с изображениями не запущен.` });
          return;
        }
        try {
          validateVisionSelection(hermes, { model: selectedModel.id, attachmentCount: visionAttachments.length });
        } catch (err) { json(res, 409, { error: err.message, vision_required: visionAttachments.length > 0 }); return; }
        let context;
        try { context = await buildAgentContext({ project, repoPath: repo.repo_path, task }); }
        catch (err) { json(res, 409, { error: err.message }); return; }
        if (!context.memory?.initialized) {
          json(res, 409, { error: 'Память проекта ещё не создана. Откройте «Память» и нажмите «Создать память проекта» перед планированием.' });
          return;
        }
        const run = createAgentRun({
          projectId, taskId: task.id, runner: 'hermes', requestedModel: String(body.model),
          requestedEffort: String(body.effort), status: 'QUEUED', phase: 'plan', contextSha256: context.sha256,
        });
        launchAgentAttempt(res, run, { phase: 'plan', expected: ['QUEUED'] },
          { repo, context, discovery: hermes, visionAttachments });
        return;
      }

      if (rest === '/agent/execute' && req.method === 'POST') {
        const body = await readBody(req);
        const run = getAgentRun(String(body.runId || ''));
        if (!run || run.project_id !== projectId) { json(res, 404, { error: 'AI run не найден' }); return; }
        if (!['PLANNED', 'APPROVED'].includes(run.status)) { json(res, 409, { error: `Run в статусе ${run.status}; нужен утверждённый план` }); return; }
        const task = getProjectTask(run.task_id);
        if (!task || task.project_id !== projectId) { json(res, 404, { error: 'Задача не найдена' }); return; }
        if (task.status !== 'APPROVED') { json(res, 409, { error: 'План должен быть отдельно утверждён владельцем (APPROVED)' }); return; }
        const repo = getProjectRepo(projectId);
        if (!repo?.repo_path) { json(res, 409, { error: 'Source repository не привязан' }); return; }
        const discovery = (await discoverRunners()).find((r) => r.id === 'hermes');
        let selectedModel;
        try { selectedModel = validateSelection(discovery, { model: run.requested_model, effort: run.requested_effort }); }
        catch (err) { json(res, 409, { error: err.message }); return; }
        const visionAttachments = await resolveVisionAttachments({ projectId, taskId: task.id, task });
        const missingImages = visionAttachments.filter((a) => a.missing);
        if (missingImages.length) { json(res, 409, { error: `Недоступны вложения: ${missingImages.map((a) => a.name).join(', ')}. Выполнение с изображениями не запущено.` }); return; }
        try { validateVisionSelection(discovery, { model: selectedModel.id, attachmentCount: visionAttachments.length }); }
        catch (err) { json(res, 409, { error: err.message, vision_required: visionAttachments.length > 0 }); return; }
        launchAgentAttempt(res, run, { phase: 'execute', expected: ['PLANNED', 'APPROVED'] },
          { repo, discovery, visionAttachments });
        return;
      }

      if (rest === '/agent/resume' && req.method === 'POST') {
        const body = await readBody(req);
        const run = getAgentRun(String(body.runId || ''));
        if (!run || run.project_id !== projectId) { json(res, 404, { error: 'AI run не найден' }); return; }
        if (!['ERROR', 'STOPPED'].includes(run.status)) {
          json(res, 409, { error: `Продолжить можно только остановленный или ошибочный run, сейчас ${run.status}` }); return;
        }
        if (String(run.phase || '').toLowerCase() !== 'execute') {
          json(res, 409, { error: 'Продолжение доступно только для разработки; план нужно подготовить отдельно' }); return;
        }
        const task = getProjectTask(run.task_id);
        if (!task || task.project_id !== projectId) { json(res, 404, { error: 'Задача не найдена' }); return; }
        if (task.status !== 'APPROVED') { json(res, 409, { error: 'Утверждённый план задачи не найден' }); return; }
        if (!task.plan_md && !run.result_md) { json(res, 409, { error: 'Сохранённый утверждённый план пуст' }); return; }
        const repo = getProjectRepo(projectId);
        if (!repo?.repo_path) { json(res, 409, { error: 'Source repository не привязан' }); return; }
        let worktree;
        try { worktree = await resolveSafeRunWorktree(run, repo); }
        catch (err) { json(res, 409, { error: `Сохранённый worktree недоступен: ${err.message}` }); return; }
        {
          // Never start a second agent on a worktree unless the first one is provably gone.
          const refuse = (reason, code) => json(res, 409, { error: reason, code, recovery: runView(run, { events: false }).recovery });
          const evidence = ownershipEvidence(run.id);
          if (!evidence.ok) { refuse(evidence.reason, evidence.code); return; }
          if (pidAlive(run.pid)) { refuse(`Процесс предыдущего запуска (PID ${run.pid}) ещё работает.`, 'PROCESS_ALIVE'); return; }
          const scan = await worktreeProcesses(worktree);
          if (scan.error) { refuse(scan.error, 'SCAN_FAILED'); return; }
          if (scan.processes.length) {
            refuse(`В рабочей копии работают процессы (${scan.processes.map((p) => `${p.command} ${p.pid}`).join(', ')}). Новая попытка не запущена.`, 'WORKTREE_BUSY');
            return;
          }
        }
        const discovery = (await discoverRunners()).find((r) => r.id === 'hermes');
        let selectedModel;
        try { selectedModel = validateSelection(discovery, { model: run.requested_model, effort: run.requested_effort }); }
        catch (err) { json(res, 409, { error: err.message }); return; }
        const visionAttachments = await resolveVisionAttachments({ projectId, taskId: task.id, task });
        const missingImages = visionAttachments.filter((a) => a.missing);
        if (missingImages.length) { json(res, 409, { error: `Недоступны вложения: ${missingImages.map((a) => a.name).join(', ')}` }); return; }
        try { validateVisionSelection(discovery, { model: selectedModel.id, attachmentCount: visionAttachments.length }); }
        catch (err) { json(res, 409, { error: err.message, vision_required: visionAttachments.length > 0 }); return; }
        const lastAttempt = runView(run, { events: false }).attempt;
        const resumeSession = lastAttempt?.ownership_released && lastAttempt?.metrics?.settlementConfirmed
          ? lastAttempt.metrics.sessionId : '';
        launchAgentAttempt(res, run, { phase: 'execute', resume: true, expected: ['STOPPED', 'ERROR'], worktree },
          { repo, discovery, visionAttachments, resumeSession,
            worktreeInfo: { worktree, branch: run.branch, baseHead: run.base_sha || '', repoPath: repo.repo_path } });
        return;
      }

      const stateMatch = rest.match(/^\/agent\/runs\/([^/]+)$/);
      if (stateMatch && req.method === 'GET') {
        const run = getAgentRun(stateMatch[1]);
        if (!run || run.project_id !== projectId) { json(res, 404, { error: 'AI run не найден' }); return; }
        const snapshot = runSnapshot(run.id);
        const query = new URL(req.url, 'http://localhost').searchParams;
        const attemptId = query.get('attempt');
        const attempt = snapshot.run.attempts.find((item) => item.id === attemptId);
        if (attempt) snapshot.run.events = readEvents(attempt.id, Math.max(0, Number(query.get('after')) || 0),
          { history: query.get('history') === '1' });
        json(res, 200, snapshot);
        return;
      }

      const inspectMatch = rest.match(/^\/agent\/runs\/([^/]+)\/inspect$/);
      if (inspectMatch && req.method === 'GET') {
        const run = getAgentRun(inspectMatch[1]);
        if (!run || run.project_id !== projectId) { json(res, 404, { error: 'AI run не найден' }); return; }
        try {
          json(res, 200, await inspectRunWorktree(run, projectId));
        } catch (err) {
          json(res, 409, { error: `Сохранённые изменения недоступны: ${err.message}` });
        }
        return;
      }

      const diffMatch = rest.match(/^\/agent\/runs\/([^/]+)\/diff$/);
      if (diffMatch && req.method === 'GET') {
        const run = getAgentRun(diffMatch[1]);
        if (!run || run.project_id !== projectId) { json(res, 404, { error: 'AI run не найден' }); return; }
        if (!run.worktree) { json(res, 409, { error: 'У run нет worktree' }); return; }
        try {
          const worktree = await resolveSafeRunWorktree(run, getProjectRepo(projectId));
          const args = run.commit_sha
            ? ['-C', worktree, 'show', '--format=fuller', '--stat', '--patch', '--find-renames', run.commit_sha]
            : ['-C', worktree, 'diff', '--stat', '--patch'];
          const { stdout } = await execFileP('git', args, { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
          json(res, 200, { diff: stdout.slice(0, 300_000), truncated: stdout.length > 300_000 });
        } catch (err) { json(res, 409, { error: err.message }); }
        return;
      }

      if (rest === '/agent/preview' && req.method === 'POST') {
        const body = await readBody(req);
        const run = getAgentRun(String(body.runId || ''));
        if (!run || run.project_id !== projectId) { json(res, 404, { error: 'AI run не найден' }); return; }
        if (!['REVIEW', 'ACCEPTED', 'COMPLETED'].includes(run.status)) { json(res, 409, { error: 'Preview доступен только после выполнения и проверки изменений' }); return; }
        if (!run.worktree) { json(res, 409, { error: 'У run нет worktree с изменениями' }); return; }
        const existing = getWorktreePreview(run.id);
        if (existing) { json(res, 200, { preview: existing, existing: true }); return; }
        const job = startJob('agent-preview', 'Preview AI-изменений', async (log) => {
          const preview = await startWorktreePreview({ runId: run.id, worktree: run.worktree });
          log('agent', `Preview: ${preview.url}`);
          return { preview };
        });
        json(res, 202, { jobId: job.id, runId: run.id });
        return;
      }

      if (rest === '/agent/preview/stop' && req.method === 'POST') {
        const body = await readBody(req);
        const run = getAgentRun(String(body.runId || ''));
        if (!run || run.project_id !== projectId) { json(res, 404, { error: 'AI run не найден' }); return; }
        await stopWorktreePreview(run.id);
        json(res, 200, { stopped: true });
        return;
      }

      if (['/agent/stop', '/agent/reconcile'].includes(rest) && req.method === 'POST') {
        const body = await readBody(req);
        const run = getAgentRun(String(body.runId || ''));
        if (!run || run.project_id !== projectId) { json(res, 404, { error: 'AI run не найден' }); return; }
        const stop = rest === '/agent/stop';
        const view = runView(run, { events: false });
        if (!view.attempts.length) {
          // Run created before attempt tracking: adopt it only on positive evidence.
          if (stop || !view.recovery.canReconcile) { json(res, 409, { error: 'Для этой попытки команда недоступна.' }); return; }
          const proof = await verifyLegacyQuiescent(run);
          if (!proof.ok) {
            json(res, 409, { error: proof.reason, code: 'LEGACY_UNVERIFIED', manualRelease: true, recovery: view.recovery }); return;
          }
          adoptLegacyAttempt(run, { outcome: run.status === 'STOPPED' ? 'stopped' : 'error', evidence: proof.evidence, sessionIds: proof.sessionIds });
          json(res, 202, runSnapshot(run.id));
          return;
        }
        let attempt = view.attempt;
        const silent = attempt && !attempt.outcome && Date.now() - Date.parse(attempt.worker_seen_at) > WORKER_TIMEOUT_MS;
        if (silent && !(await workerAlive(attempt))) {
          claimStaleAttempt(attempt.id);
          attempt = getAttempt(attempt.id);
        }
        if (attempt?.outcome === 'unknown') {
          if (attempt.metrics.sessionId && attempt.metrics.admissionId) {
            recordEvent(attempt.id, 'status', stop ? 'Повторно проверяю возможность прервать эту сессию.' : 'Проверяю состояние этой сессии.');
            void recoverAgentAttempt(getAgentRun(run.id), attempt, stop);
          } else {
            json(res, 409, { error: 'Нет идентификаторов сессии Hermes: Studio не может подтвердить остановку агента, новый запуск заблокирован.',
              code: 'NO_SESSION_IDS', manualRelease: true, recovery: runView(getAgentRun(run.id), { events: false }).recovery });
            return;
          }
        } else if (stop && attempt && !attempt.outcome && attempt.activity !== 'finalizing') {
          requestAttemptStop(attempt.id);
        } else {
          json(res, 409, { error: 'Для этой попытки команда недоступна.' }); return;
        }
        json(res, 202, runSnapshot(run.id));
        return;
      }

      if (rest === '/agent/release-manual' && req.method === 'POST') {
        // Last resort when no receipt can be read. The owner asserts; Studio still checks the machine.
        const body = await readBody(req);
        const run = getAgentRun(String(body.runId || ''));
        if (!run || run.project_id !== projectId) { json(res, 404, { error: 'AI run не найден' }); return; }
        if (body.confirm !== true) { json(res, 400, { error: 'Нужно явное подтверждение владельца.' }); return; }
        const view = runView(run, { events: false });
        if (!view.recovery.canManualRelease) { json(res, 409, { error: 'Для этого запуска ручное подтверждение недоступно.' }); return; }
        const refuse = (reason) => json(res, 409, { error: reason, code: 'RELEASE_REFUSED' });
        if (pidAlive(run.pid)) { refuse(`Процесс запуска (PID ${run.pid}) ещё работает.`); return; }
        if (view.attempt && await workerAlive(view.attempt)) { refuse('Исполнитель Studio ещё работает.'); return; }
        const ledger = legacySessionIds(run);
        if (ledger.length) {
          const sessions = hermesSessionsEnded(ledger);
          if (sessions.open?.length) { refuse(sessions.reason); return; }
        }
        const scan = await worktreeProcesses(run.worktree);
        if (scan.error) { refuse(scan.error); return; }
        if (scan.processes.length) { refuse(`В рабочей копии работают процессы: ${scan.processes.map((p) => `${p.command} ${p.pid}`).join(', ')}.`); return; }
        if (!view.attempts.length) {
          adoptLegacyAttempt(run, { outcome: run.status === 'STOPPED' ? 'stopped' : 'error', source: 'owner-confirmed' });
        } else {
          const note = 'Владелец подтвердил, что агент не работает. Studio проверила процессы рабочей копии и сессии Hermes.';
          if (!view.attempt.outcome) claimStaleAttempt(view.attempt.id);
          if (!releaseAttemptManually(view.attempt.id, note)) { refuse('Состояние попытки изменилось. Обновите карточку.'); return; }
          updateAgentRun(run.id, { status: 'ERROR', error: note, pid: 0, finished_at: nowIso() });
          if (run.phase === 'execute') updateProjectTask(run.task_id, { status: 'APPROVED' });
        }
        json(res, 202, runSnapshot(run.id));
        return;
      }

      const protectedMatch = rest.match(/^\/agent\/protected\/([^/]+)\/(decide|apply)$/);
      if (protectedMatch && req.method === 'POST') {
        const proposal = getProposal(protectedMatch[1]);
        if (!proposal || proposal.project_id !== projectId) { json(res, 404, { error: 'Предложение не найдено' }); return; }
        const body = await readBody(req);
        try {
          if (protectedMatch[2] === 'decide') {
            decideProposal(proposal.id, { decision: String(body.decision || ''), patchSha256: String(body.patchSha256 || ''),
              path: String(body.path || ''), note: String(body.note || '') });
          } else {
            const run = getAgentRun(proposal.run_id);
            if (run?.status !== 'REVIEW') { json(res, 409, { error: 'Применять решение можно к результату, который ждёт проверки (REVIEW).' }); return; }
            const worktree = await resolveSafeRunWorktree(run, getProjectRepo(projectId));
            const { commit } = await applyProposal(proposal.id, worktree);
            const state = await statusWorktree(worktree, run.base_sha || '');
            updateAgentRun(run.id, { commit_sha: commit, changed_files_json: state.files });
            updateProjectTask(run.task_id, { released_sha: commit, changed_files_json: state.files });
          }
        } catch (error) { json(res, error.status || 409, { error: error.message }); return; }
        json(res, 200, runSnapshot(proposal.run_id));
        return;
      }

      const recheckMatch = rest.match(/^\/agent\/runs\/([^/]+)\/recheck$/);
      if (recheckMatch && req.method === 'POST') {
        const run = getAgentRun(recheckMatch[1]);
        if (!run || run.project_id !== projectId) { json(res, 404, { error: 'AI run не найден' }); return; }
        const view = decorateRun(runView(run, { events: false }));
        if (!view.protected.canRecheck) {
          json(res, 409, { error: 'Перепроверка без AI недоступна: запуск не отклонён из-за защищённого файла или завершение агента не доказано.', recovery: view.recovery }); return;
        }
        if (rechecking.has(run.id)) { json(res, 409, { error: 'Перепроверка уже выполняется.' }); return; }
        rechecking.add(run.id);
        try {
          const repo = getProjectRepo(projectId);
          const worktree = await resolveSafeRunWorktree(run, repo);
          if (pidAlive(run.pid)) { json(res, 409, { error: `Процесс запуска (PID ${run.pid}) ещё работает.` }); return; }
          const scan = await worktreeProcesses(worktree);
          if (scan.error || scan.processes.length) { json(res, 409, { error: scan.error || 'В рабочей копии работают процессы. Перепроверка отложена.' }); return; }
          const task = getProjectTask(run.task_id);
          await finalizeExecution({
            run, task, project: getProject(projectId), worktree, branch: run.branch, baseHead: run.base_sha || '', recheck: true,
            resultText: 'Сохранённый результат перепроверен без повторного запуска AI: защищённые файлы изъяты и сохранены как предложения владельцу. Исходный отчёт агента Studio не сохранила.',
            sessions: Number(run.progress?.sessions) || 1, checkpoint: run.progress?.checkpoint || null,
          });
        } catch (error) { json(res, 409, { error: error.message }); return; }
        finally { rechecking.delete(run.id); }
        json(res, 200, runSnapshot(run.id));
        return;
      }

      if (rest === '/releases' && req.method === 'GET') {
        json(res, 200, { releases: getReleases(projectId) });
        return;
      }

      if (rest === '/releases' && req.method === 'POST') {
        const body = await readBody(req);
        if (!body.releasedAt || !body.sha || !body.url) {
          json(res, 400, { error: 'Релиз нельзя зафиксировать без подтверждённых releasedAt, SHA и URL' });
          return;
        }
        let releaseTask = null;
        if (body.taskId) {
          releaseTask = getProjectTask(String(body.taskId));
          if (!releaseTask || releaseTask.project_id !== projectId) { json(res, 409, { error: 'Задача для релиза не найдена в проекте' }); return; }
          if (!['COMPLETED', 'RELEASED'].includes(releaseTask.status)) {
            json(res, 409, { error: 'Релиз можно связать только с задачей, уже интегрированной в source (COMPLETED)' }); return;
          }
        }
        const release = saveRelease({
          projectId, version: String(body.version || ''), environment: String(body.environment || 'preview'),
          sha: String(body.sha), url: String(body.url), prUrl: String(body.prUrl || ''),
          summary: String(body.summary || ''), checks: body.checks || [], evidence: body.evidence || [],
          rollback: String(body.rollback || ''), releasedAt: String(body.releasedAt),
        });
        if (releaseTask) {
          updateProjectTask(releaseTask.id, { status: 'RELEASED', released_sha: String(body.sha) });
          if (releaseTask.agent_run_id) updateAgentRun(releaseTask.agent_run_id, { status: 'RELEASED', phase: 'released' });
        }
        let memoryWarning = '';
        const repo = getProjectRepo(projectId);
        if (repo?.repo_path) {
          try {
            await recordReleaseMemory({ repoPath: repo.repo_path, release });
            const state = await inspectRepo(repo.repo_path);
            updateProjectRepo(projectId, { head_sha: state.head, status: state.dirty ? 'linked_dirty' : 'linked', last_checked_at: nowIso() });
          } catch (err) { memoryWarning = err.message; }
        }
        json(res, 201, { release, project: getProject(projectId), memoryWarning });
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
      if (!job) {
        const attempt = getAttempt(pathname.split('/').pop());
        if (attempt) {
          const snapshot = runSnapshot(attempt.run_id);
          const status = attempt.outcome ? (attempt.outcome === 'done' ? 'done' : 'error') : 'running';
          json(res, 200, { job: { id: attempt.id, status, log: readEvents(attempt.id),
            result: status === 'done' ? { ...snapshot, plan: snapshot.run.phase === 'plan' ? snapshot.run.result_md : undefined } : null,
            error: attempt.error, started_at: attempt.started_at, finished_at: attempt.finished_at } });
          return;
        }
      }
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
    if (pathname === '/app.js' || pathname === '/engine.js' || pathname === '/styles.css' || pathname === '/favicon.svg') {
      await fileResponse(res, path.join(PUBLIC_DIR, pathname.slice(1)));
      return;
    }

    json(res, 404, { error: 'Не найдено' });
  } catch (err) {
    console.error(err);
    json(res, 500, { error: err.message });
  }
});


/* ---------------- isolated origin for third-party template code ----------------
   Discovered templates and built previews are third-party code. They are served
   from a separate origin with no CORS, so a template script cannot read studio
   APIs, local services or SAPUN data even when it runs in an iframe. */
const ISOLATED_PORT = Number(process.env.STUDIO_ISOLATED_PORT || PORT + 2);
const ISOLATED_ROOT = path.join(DATA_DIR, 'media', 'discovered');
const PREVIEW_ROOT = path.join(DATA_DIR, 'previews');

const isolatedServer = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${HOST}:${ISOLATED_PORT}`);
    let pathname;
    try { pathname = decodeURIComponent(url.pathname); } catch { res.writeHead(400); res.end('bad path'); return; }
    const isPreview = pathname.startsWith('/previews/');
    const file = safeJoin(isPreview ? PREVIEW_ROOT : ISOLATED_ROOT, isPreview ? pathname.slice('/previews'.length) : pathname);
    if (!file) { res.writeHead(400); res.end('bad path'); return; }
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('content-security-policy', "default-src 'self' data: blob: https: 'unsafe-inline' 'unsafe-eval'");
    await fileResponse(res, file);
  } catch (err) {
    res.writeHead(404); res.end('not found');
  }
});
isolatedServer.listen(ISOLATED_PORT, HOST, () => {
  console.log(`Изолированный просмотр шаблонов: http://${HOST}:${ISOLATED_PORT}`);
});

getDb();
reconcileRuntimes(listRuntimes()).catch((err) => console.error('[runtime reconcile]', err));
server.listen(PORT, HOST, () => {
  console.log(`SAPUN Site Studio: http://${HOST}:${PORT}`);
  console.log(`Данные: ${DATA_DIR}`);
});

async function shutdown() {
  try { await stopAllRuntimes(); } catch { /* best effort */ }
  try { await stopAllWorktreePreviews(); } catch { /* best effort */ }
  try { isolatedServer.close(); } catch { /* best effort */ }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
