// Acceptance for protected template files: prevention, capture, owner decision bound to the exact diff, recheck without AI.
// Isolated Studio, fresh SQLite, temporary Git repositories, fixture Hermes. No real provider is called.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import { chromium } from 'playwright-core';

const exec = promisify(execFile);
const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sapun-protected-')));
const bin = fileURLToPath(new URL('./fixtures/studio-hermes.mjs', import.meta.url));
const serverFile = fileURLToPath(new URL('../src/server.js', import.meta.url));
const data = path.join(root, 'database');
const hermesHome = path.join(root, 'hermes');
await fs.mkdir(hermesHome);
await fs.writeFile(path.join(hermesHome, '.env'), 'DEEPSEEK_API_KEY=isolated-fixture\n');
const catalog = http.createServer((_req, res) => res.end(JSON.stringify({
  data: [{ id: 'fixture-model', effort: { supported_levels: ['low'] } }],
}))).listen(0, '127.0.0.1');
await once(catalog, 'listening');
const ports = net.createServer().listen(0, '127.0.0.1');
await once(ports, 'listening');
const port = ports.address().port;
await new Promise((resolve) => ports.close(resolve));
const url = `http://127.0.0.1:${port}`;
let studio;
let log = '';
const strays = [];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(resource, method = 'GET', body, expected = 200) {
  const response = await fetch(url + resource, { method, headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json();
  assert.equal(response.status, expected, `${method} ${resource} -> ${response.status} ${result.error || ''}`);
  return result;
}
async function until(check, what, timeout = 40_000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) { last = await check(); if (last) return last; await wait(150); }
  throw new Error(`Timed out: ${what}\n${log}`);
}

studio = spawn(process.execPath, [serverFile], { stdio: ['ignore', 'pipe', 'pipe'], env: {
  ...process.env, PORT: String(port), HOST: '127.0.0.1', STUDIO_DATA_DIR: data, HERMES_HOME: hermesHome,
  HERMES_BIN: bin, STUDIO_HERMES_BRIDGE: bin, STUDIO_WORKER_TIMEOUT_MS: '3000',
  STUDIO_DEEPSEEK_MODELS_URL: `http://127.0.0.1:${catalog.address().port}/models`,
} });
studio.stdout.on('data', (chunk) => { log += chunk; });
studio.stderr.on('data', (chunk) => { log += chunk; });
await until(async () => api('/api/projects').then(() => true, () => false), 'Studio start', 10_000);


const out = process.env.STUDIO_TEST_SCREENSHOTS;
if (out) await fs.mkdir(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await (await browser.newContext({ viewport: { width: 1360, height: 1000 }, locale: 'ru-RU' })).newPage();
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(error.message));
page.on('dialog', (dialog) => dialog.accept());
const open = async (p) => { await page.goto(`${url}/#/p/${p.prefix.split('/').pop()}/ai?task=${p.task.id}&run=${p.runId}`); await page.reload(); await page.locator('.agent-run').waitFor(); };
const shot = async (name) => { if (out) await page.locator('#agent-current-run').screenshot({ path: path.join(out, name + '.png') }); };
const LOCK = 'docs/template-reference/TEMPLATE-LOCK.md';
const baseLock = await fs.readFile(new URL('./fixtures/ktm-template-lock.md', import.meta.url), 'utf8');
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');

async function project(name, description, plan) {
  const repo = path.join(root, name);
  await fs.mkdir(path.join(repo, 'site'), { recursive: true });
  await fs.mkdir(path.join(repo, 'docs/template-reference'), { recursive: true });
  await fs.writeFile(path.join(repo, 'site/index.html'), '<h1>Проверка</h1>\n');
  await fs.writeFile(path.join(repo, LOCK), baseLock);
  await fs.writeFile(path.join(repo, '.gitignore'), '.fixture/\n');
  await exec('git', ['init', '-q', repo]);
  await exec('git', ['-C', repo, 'config', 'user.email', 'studio-test@example.test']);
  await exec('git', ['-C', repo, 'config', 'user.name', 'Studio Test']);
  await exec('git', ['-C', repo, 'add', '.']);
  await exec('git', ['-C', repo, 'commit', '-qm', 'fixture']);
  const { project: created } = await api('/api/projects', 'POST', { name, brief_text: 'Локальная проверка защиты файлов шаблона в Studio' }, 201);
  const prefix = `/api/projects/${created.id}`;
  await api(prefix + '/repo', 'POST', { repoPath: repo });
  await api(prefix + '/memory/init', 'POST');
  const { task } = await api(prefix + '/tasks', 'POST', { title: description, description }, 201);
  const planned = await api(prefix + '/agent/plan', 'POST', { taskId: task.id, description, model: 'fixture-model', effort: 'low' }, 202);
  await until(async () => (await api(`${prefix}/agent/runs/${planned.runId}`)).run.status === 'PLANNED', 'plan');
  { const d = new DatabaseSync(path.join(data, 'studio.db')); d.prepare('UPDATE project_tasks SET plan_md = ? WHERE id = ?').run(plan, task.id); d.close(); }
  return { prefix, repo, runId: planned.runId, task };
}
const state = (p) => api(`${p.prefix}/agent/runs/${p.runId}`);
const db = () => new DatabaseSync(path.join(data, 'studio.db'));
const planText = [
  '## План', '1. Изменить `site/index.html`.',
  '2. Заполнить `docs/template-reference/TEMPLATE-LOCK.md` — строка в журнале отклонений.',
  '3. Не менять TEMPLATE-LOCK.md кроме журнала отклонений.', '4. Проверить сборку командой `npm test`.',
].join('\n');
const gitShow = (repo, ref) => exec('git', ['-C', repo, 'show', ref]).then((r) => r.stdout);

try {
  // ---------- 1. plan time: the contradiction is visible before approval ----------
  const a = await project('guard', 'PROTECTED_FIXTURE запись в журнал', planText);
  const preview = await state(a);
  assert.equal(preview.run.protected.conflicts.length, 1, 'only the write request is a conflict');
  assert.equal(preview.run.protected.conflicts[0].intent, 'deviation_log');
  assert.equal(preview.run.protected.conflicts[0].line, 3);
  await open(a);
  await page.locator('[data-protected-conflicts]').waitFor();
  assert.match(await page.locator('[data-protected-conflicts]').innerText(), /строка 3 плана/);
  await shot('01-plan-conflict');
  await page.locator('#agent-approve').click();
  await page.locator('#agent-execute').waitFor();
  assert.equal((await state(a)).run.protected.proposals.length, 0, 'approving the plan grants nothing');

  // ---------- 2. execution: prevention, capture, other results preserved ----------
  await api(`${a.prefix}/agent/execute`, 'POST', { runId: a.runId }, 202);
  const review = await until(async () => { const s = await state(a); return ['REVIEW', 'ERROR'].includes(s.run.status) && s; }, 'run settles', 60_000);
  assert.equal(review.run.status, 'REVIEW', review.run.error);
  const worktree = review.run.worktree;
  assert.equal(await fs.readFile(path.join(worktree, '.fixture/protected-blocked'), 'utf8'), 'EACCES', 'the file was read-only for the agent');
  assert.equal(await fs.readFile(path.join(worktree, LOCK), 'utf8'), baseLock, 'the protected file is restored');
  assert.match(await fs.readFile(path.join(worktree, 'site/index.html'), 'utf8'), /Попытка 1/, 'other results are kept');
  const changed = review.run.changed_files.map((file) => file.path || file);
  assert.ok(changed.includes('site/index.html'));
  assert.ok(!changed.includes(LOCK), 'the protected file is not part of the result');
  const [proposal] = review.run.protected.proposals;
  await open(a);
  await page.locator('[data-protected-proposal][data-status=pending]').waitFor();
  await shot('02-proposal-pending');
  assert.equal(review.run.protected.proposals.length, 1);
  assert.equal(proposal.status, 'pending');
  assert.equal(proposal.kind, 'deviation_log');
  assert.match(proposal.patch, /\+\| 2026-11-29 \| Header/);
  assert.equal(proposal.patch_sha256, sha(proposal.patch));
  assert.equal(proposal.history[0].decision, 'proposed');

  // ---------- 3. owner decision is bound to this file and this exact diff ----------
  await api(`${a.prefix}/agent/protected/${proposal.id}/decide`, 'POST',
    { decision: 'approve', path: LOCK, patchSha256: sha('другой diff') }, 409);
  await api(`${a.prefix}/agent/protected/${proposal.id}/decide`, 'POST',
    { decision: 'approve', path: 'docs/template-reference/other.md', patchSha256: proposal.patch_sha256 }, 409);
  await api(`${a.prefix}/agent/protected/${proposal.id}/apply`, 'POST', {}, 409); // not approved yet
  await api(`${a.prefix}/agent/protected/${proposal.id}/decide`, 'POST',
    { decision: 'approve', path: LOCK, patchSha256: proposal.patch_sha256, note: 'Согласовано' }, 200);
  await api(`${a.prefix}/agent/protected/${proposal.id}/decide`, 'POST',
    { decision: 'reject', path: LOCK, patchSha256: proposal.patch_sha256 }, 409); // a decision is final
  assert.equal(await fs.readFile(path.join(worktree, LOCK), 'utf8'), baseLock, 'approval alone changes nothing');
  const headBefore = (await exec('git', ['-C', worktree, 'rev-parse', 'HEAD'])).stdout.trim();
  const applied = await api(`${a.prefix}/agent/protected/${proposal.id}/apply`, 'POST', {}, 200);
  const done = applied.run.protected.proposals[0];
  assert.equal(done.status, 'applied');
  assert.notEqual(applied.run.commit_sha, headBefore);
  assert.equal(sha(await fs.readFile(path.join(worktree, LOCK))), done.proposed_sha256, 'exactly the approved content is written');
  assert.match(await gitShow(worktree, `${applied.run.commit_sha}:${LOCK}`), /2026-11-29 \| Header/);
  assert.equal(await gitShow(worktree, `${headBefore}:${LOCK}`), baseLock, 'the candidate commit stayed free of the protected change');
  assert.deepEqual(done.history.map((entry) => entry.decision), ['proposed', 'approved', 'applied']);
  await api(`${a.prefix}/agent/protected/${proposal.id}/apply`, 'POST', {}, 409);
  assert.equal(await fs.readFile(path.join(a.repo, LOCK), 'utf8'), baseLock, 'the source repository was never touched');
  await open(a);
  await page.locator('[data-protected-proposal][data-status=applied]').waitFor();
  await shot('03-proposal-applied');

  // ---------- 4. KTM-like rejection: recheck the saved result without a new AI run ----------
  const b = await project('ktmlike', 'PROTECTED_FIXTURE_FAIL результат отклонён', planText);
  await api(`${b.prefix}/tasks/${b.task.id}`, 'PATCH', { status: 'APPROVED' });
  await api(`${b.prefix}/agent/execute`, 'POST', { runId: b.runId }, 202);
  const failed = await until(async () => { const s = await state(b); return s.run.status === 'ERROR' && s; }, 'b fails');
  assert.equal(failed.run.protected.canRecheck, false, 'an ordinary failure is not promoted to review');
  await api(`${b.prefix}/agent/runs/${b.runId}/recheck`, 'POST', {}, 409);
  // Studio before this change rejected a finished run because the protected file was dirty.
  { const d = db(); d.prepare("UPDATE agent_runs SET error = ?, progress_json = json_patch(progress_json, ?) WHERE id = ?")
    .run('Защищённый TEMPLATE-LOCK.md изменён агентом. Изменение не принято; требуется отдельное решение владельца.',
      JSON.stringify({ lastErrorCode: 'PROTECTED_FILE' }), b.runId); d.close(); }
  const rejected = await state(b);
  assert.equal(rejected.run.protected.canRecheck, true);
  const lockDirty = await fs.readFile(path.join(rejected.run.worktree, LOCK), 'utf8');
  assert.notEqual(lockDirty, baseLock, 'the saved worktree still carries the agent edit');
  const callsBefore = JSON.parse(await fs.readFile(path.join(rejected.run.worktree, '.fixture/attempt.json'), 'utf8')).count;
  const attemptsBefore = rejected.run.attempts.length;
  await open(b);
  await shot('04-rejected-recheck-available');
  await page.locator('#agent-recheck').click();
  await page.locator('#agent-accept').waitFor();
  await shot('05-rechecked-review');
  const rechecked = await state(b);
  assert.equal(rechecked.run.status, 'REVIEW');
  assert.equal(rechecked.task.status, 'REVIEW');
  assert.equal(await fs.readFile(path.join(rechecked.run.worktree, LOCK), 'utf8'), baseLock);
  assert.ok(rechecked.run.changed_files.map((file) => file.path || file).includes('site/index.html'));
  assert.equal(rechecked.run.protected.proposals.length, 1);
  assert.equal(JSON.parse(await fs.readFile(path.join(rechecked.run.worktree, '.fixture/attempt.json'), 'utf8')).count, callsBefore, 'no AI was started');
  assert.equal(rechecked.run.attempts.length, attemptsBefore, 'no new attempt was created');
  await api(`${b.prefix}/agent/runs/${b.runId}/recheck`, 'POST', {}, 409);
  // Rejecting keeps the remaining results and leaves the file as it was.
  const [second] = rechecked.run.protected.proposals;
  const rejectedRun = await api(`${b.prefix}/agent/protected/${second.id}/decide`, 'POST',
    { decision: 'reject', path: LOCK, patchSha256: second.patch_sha256, note: 'Не согласовано' }, 200);
  assert.equal(rejectedRun.run.protected.proposals[0].status, 'rejected');
  assert.equal(rejectedRun.run.status, 'REVIEW');
  assert.equal(await fs.readFile(path.join(rechecked.run.worktree, LOCK), 'utf8'), baseLock);
  await api(`${b.prefix}/agent/protected/${second.id}/apply`, 'POST', {}, 409);

  // ---------- 5. tampering after approval fails closed ----------
  const c = await project('tamper', 'PROTECTED_FIXTURE подмена после согласования', planText);
  await api(`${c.prefix}/tasks/${c.task.id}`, 'PATCH', { status: 'APPROVED' });
  await api(`${c.prefix}/agent/execute`, 'POST', { runId: c.runId }, 202);
  const cReview = await until(async () => { const s = await state(c); return s.run.status === 'REVIEW' && s; }, 'c review', 60_000);
  const [cp] = cReview.run.protected.proposals;
  await api(`${c.prefix}/agent/protected/${cp.id}/decide`, 'POST', { decision: 'approve', path: LOCK, patchSha256: cp.patch_sha256 }, 200);
  // (a) the stored diff is altered after the decision
  { const d = db(); d.prepare('UPDATE protected_proposals SET patch = ? WHERE id = ?').run(cp.patch + '\n+| подмена |\n', cp.id); d.close(); }
  assert.match((await api(`${c.prefix}/agent/protected/${cp.id}/apply`, 'POST', {}, 409)).error, /повреждён/);
  { const d = db(); d.prepare('UPDATE protected_proposals SET patch = ? WHERE id = ?').run(cp.patch, cp.id); d.close(); }
  assert.equal((await state(c)).run.protected.proposals[0].status, 'approved', 'a refused apply leaves the approval usable');
  // (b) the protected file itself changes after the decision
  const wt = cReview.run.worktree;
  const headC = (await exec('git', ['-C', wt, 'rev-parse', 'HEAD'])).stdout.trim();
  await fs.writeFile(path.join(wt, LOCK), baseLock + '\nлишняя строка\n');
  await exec('git', ['-C', wt, 'add', '-A']);
  await exec('git', ['-C', wt, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'tamper']);
  assert.match((await api(`${c.prefix}/agent/protected/${cp.id}/apply`, 'POST', {}, 409)).error, /отличается/);
  await exec('git', ['-C', wt, 'reset', '-q', '--hard', headC]);
  // (c) a patch that names another file is confined to the approved path
  const evil = cp.patch + `diff --git a/site/index.html b/site/index.html\n--- a/site/index.html\n+++ b/site/index.html\n@@ -1 +1 @@\n-<h1>Проверка</h1>\n+<h1>ВЗЛОМ</h1>\n`;
  { const d = db(); d.prepare('UPDATE protected_proposals SET patch = ?, patch_sha256 = ? WHERE id = ?').run(evil, sha(evil), cp.id); d.close(); }
  // (an attacker who also rewrote the hash still cannot write outside the approved file: --include confines the patch)
  // (d) concurrent applies: exactly one wins
  const races = await Promise.all([1, 2, 3].map(() => fetch(`${url}${c.prefix}/agent/protected/${cp.id}/apply`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: '{}' }).then((r) => r.status)));
  assert.deepEqual(races.sort(), [200, 409, 409], `concurrent apply: ${races}`);
  assert.equal(sha(await fs.readFile(path.join(wt, LOCK))), cp.proposed_sha256);
  assert.doesNotMatch(await fs.readFile(path.join(wt, 'site/index.html'), 'utf8'), /ВЗЛОМ/, 'nothing outside the approved file was written');
  // (e) an approval of one proposal never authorises another one
  const other = (await state(a)).run.protected.proposals[0];
  await api(`${c.prefix}/agent/protected/${other.id}/decide`, 'POST', { decision: 'approve', path: LOCK, patchSha256: other.patch_sha256 }, 404);

  assert.deepEqual(pageErrors, []);
  console.log('Protected files: plan conflicts, read-only guard, exact-diff decisions, apply and recheck without AI verified.');
} catch (error) {
  console.error(log);
  throw error;
} finally {
  await browser.close();
  if (studio.exitCode === null) { const closing = once(studio, 'exit'); studio.kill('SIGTERM'); await closing; }
  catalog.close();
  await fs.rm(root, { force: true, recursive: true });
}
