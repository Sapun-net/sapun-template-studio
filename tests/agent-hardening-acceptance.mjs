// Regression acceptance for the PR #14 review findings (P1 x2, P2 x2).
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
import { worktreeProcesses } from '../src/agent-quiescence.js';

const exec = promisify(execFile);
const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sapun-agent-hardening-')));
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

async function project(name, description) {
  const repo = path.join(root, name);
  await fs.mkdir(path.join(repo, 'site'), { recursive: true });
  await fs.writeFile(path.join(repo, 'site/index.html'), '<h1>Проверка</h1>\n');
  await fs.writeFile(path.join(repo, '.gitignore'), '.fixture/\n');
  await exec('git', ['init', '-q', repo]);
  await exec('git', ['-C', repo, 'config', 'user.email', 'studio-test@example.test']);
  await exec('git', ['-C', repo, 'config', 'user.name', 'Studio Test']);
  await exec('git', ['-C', repo, 'add', '.']);
  await exec('git', ['-C', repo, 'commit', '-qm', 'fixture']);
  const { project: created } = await api('/api/projects', 'POST', { name, brief_text: 'Проверка защиты запуска' }, 201);
  const prefix = `/api/projects/${created.id}`;
  await api(prefix + '/repo', 'POST', { repoPath: repo });
  await api(prefix + '/memory/init', 'POST');
  const { task } = await api(prefix + '/tasks', 'POST', { title: description, description }, 201);
  const plan = await api(prefix + '/agent/plan', 'POST', { taskId: task.id, description, model: 'fixture-model', effort: 'low' }, 202);
  await until(async () => (await api(`${prefix}/agent/runs/${plan.runId}`)).run.status === 'PLANNED', 'plan');
  await api(`${prefix}/tasks/${task.id}`, 'PATCH', { status: 'APPROVED' });
  return { prefix, runId: plan.runId, task };
}
const state = (p) => api(`${p.prefix}/agent/runs/${p.runId}`);
const db = () => new DatabaseSync(path.join(data, 'studio.db'));

try {
  // ---------- P1 #1: an old ERROR run must not start on top of a live session ----------
  const a = await project('legacy', 'Проверка параллельного запуска');
  await api(`${a.prefix}/agent/execute`, 'POST', { runId: a.runId }, 202);
  const failed = await until(async () => { const s = await state(a); return s.run.status === 'ERROR' && s; }, 'first attempt fails');
  const worktree = failed.run.worktree;
  assert.ok(worktree);

  // Reproduce the legacy shape: no attempt rows, plus a live process in the worktree.
  const live = spawn('sleep', ['120'], { cwd: worktree, stdio: 'ignore' });
  strays.push(live);
  { const d = db(); d.prepare('DELETE FROM agent_attempts WHERE run_id = ?').run(a.runId); d.close(); }
  const legacy = await state(a);
  assert.equal(legacy.run.attempts.length, 0);
  assert.equal(legacy.run.recovery.state, 'legacy_unverified');
  assert.equal(legacy.run.recovery.canResume, false);
  const refused = await api(`${a.prefix}/agent/resume`, 'POST', { runId: a.runId }, 409);
  assert.equal(refused.code, 'LEGACY_UNVERIFIED');
  assert.match(refused.error, /не может доказать/);
  // The old behaviour (HTTP 202 and a second agent) must not happen even if the guard were bypassed by a pid-only check.
  { const d = db(); d.prepare('UPDATE agent_runs SET pid = ? WHERE id = ?').run(live.pid, a.runId); d.close(); }
  await api(`${a.prefix}/agent/resume`, 'POST', { runId: a.runId }, 409);
  const unverified = await api(`${a.prefix}/agent/reconcile`, 'POST', { runId: a.runId }, 409);
  assert.equal(unverified.manualRelease, true);
  await api(`${a.prefix}/agent/release-manual`, 'POST', { runId: a.runId }, 400);
  const busy = await api(`${a.prefix}/agent/release-manual`, 'POST', { runId: a.runId, confirm: true }, 409);
  assert.match(busy.error, /PID|процесс/i);
  assert.equal((await state(a)).run.attempts.length, 0, 'a refused release must leave no ledger entry');
  live.kill('SIGKILL');
  await once(live, 'exit');
  { const d = db(); d.prepare('UPDATE agent_runs SET pid = 0 WHERE id = ?').run(a.runId); d.close(); }
  // Owner confirmation plus a clean machine adopts the legacy run; atomically, only one resume wins.
  await api(`${a.prefix}/agent/release-manual`, 'POST', { runId: a.runId, confirm: true }, 202);
  const adopted = await state(a);
  assert.equal(adopted.run.recovery.canResume, true);
  assert.equal(adopted.run.attempts[0].outcome, 'error');
  assert.equal(adopted.run.attempts[0].metrics.adopted, true);
  const racers = await Promise.all([1, 2, 3].map(() => fetch(`${url}${a.prefix}/agent/resume`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ runId: a.runId }) }).then((r) => r.status)));
  assert.deepEqual(racers.sort(), [202, 409, 409], `concurrent resume: ${racers}`);
  await until(async () => (await state(a)).run.attempt?.activity === 'waiting_model', 'second attempt waits for the model');
  await api(`${a.prefix}/agent/stop`, 'POST', { runId: a.runId }, 202);
  await until(async () => (await state(a)).run.status === 'STOPPED', 'stop confirmed');

  // ---------- P1 #2: worker crash must leave a path to recovery ----------
  const b = await project('crash', 'LAGGING_METRICS проверка аварии исполнителя');
  await api(`${b.prefix}/agent/execute`, 'POST', { runId: b.runId }, 202);
  await until(async () => (await state(b)).run.status === 'ERROR', 'b first attempt fails');
  await api(`${b.prefix}/agent/resume`, 'POST', { runId: b.runId }, 202);
  const running = await until(async () => { const s = await state(b); return s.run.attempt?.activity === 'waiting_model' && s; }, 'b waits for the model');
  const workerPid = running.run.attempt.metrics.workerPid;
  assert.ok(workerPid, 'worker pid is recorded');
  const worktreeB = running.run.worktree;
  const callsBefore = JSON.parse(await fs.readFile(path.join(worktreeB, '.fixture/attempt.json'), 'utf8'));
  process.kill(workerPid, 'SIGKILL');
  const lost = await until(async () => { const s = await state(b); return s.run.recovery.state === 'worker_lost' && s; }, 'worker loss is detected');
  assert.equal(lost.run.connection, 'unconfirmed');
  assert.equal(lost.run.recovery.canReconcile, true);
  assert.equal(lost.run.recovery.canResume, false);
  await api(`${b.prefix}/agent/resume`, 'POST', { runId: b.runId }, 409);
  // Hermes cannot answer yet: the state stays unconfirmed and nothing is reported as stopped.
  await fs.writeFile(path.join(hermesHome, 'inspect-mode'), 'pending');
  await api(`${b.prefix}/agent/reconcile`, 'POST', { runId: b.runId }, 202);
  await wait(1200);
  const pending = await state(b);
  assert.notEqual(pending.run.status, 'STOPPED');
  assert.equal(pending.run.attempt.ownership_released, 0);
  await api(`${b.prefix}/agent/resume`, 'POST', { runId: b.runId }, 409);
  // A terminal receipt is read back without re-sending the task to the agent.
  await fs.writeFile(path.join(hermesHome, 'inspect-mode'), 'terminal');
  await api(`${b.prefix}/agent/reconcile`, 'POST', { runId: b.runId }, 202);
  const recovered = await until(async () => { const s = await state(b); return s.run.attempt.ownership_released === 1 && s; }, 'receipt confirms the attempt');
  assert.equal(recovered.run.attempt.outcome, 'error');
  assert.equal(recovered.run.usage_view.attempt.tokens, 1100, 'receipt tokens survive the crash');
  assert.equal(recovered.run.usage_view.attempt.source, 'receipt');
  const callsAfter = JSON.parse(await fs.readFile(path.join(worktreeB, '.fixture/attempt.json'), 'utf8'));
  assert.equal(callsAfter.count, callsBefore.count, 'reconcile must not send the task again');
  // A stray process still living in the worktree keeps the door shut even after a terminal receipt.
  const stray = spawn('sleep', ['120'], { cwd: worktreeB, stdio: 'ignore' });
  strays.push(stray);
  const blocked = await api(`${b.prefix}/agent/resume`, 'POST', { runId: b.runId }, 409);
  assert.equal(blocked.code, 'WORKTREE_BUSY');
  stray.kill('SIGKILL');
  await once(stray, 'exit');
  await until(async () => !(await worktreeProcesses(worktreeB)).processes.length, 'worktree is quiet');
  await api(`${b.prefix}/agent/resume`, 'POST', { runId: b.runId }, 202);
  const done = await until(async () => { const s = await state(b); return s.run.status === 'REVIEW' && s; }, 'development completes after recovery', 60_000);

  // ---------- P2 #1: tokens ----------
  const usage = done.run.usage_view;
  assert.ok(usage.attempt.tokens > 0, 'lagging live counters do not hide the receipt');
  assert.equal(usage.attempt.source, 'receipt');
  const perAttempt = done.run.attempts.map((attempt) => attempt.metrics.receipt?.total || 0);
  assert.equal(usage.task.tokens, perAttempt.reduce((sum, value) => sum + value, 0), 'each attempt is counted exactly once');
  assert.ok(usage.task.tokens > usage.attempt.tokens, 'task total is wider than the current attempt');
  assert.equal(usage.attempt.cost, null, 'no confirmed cost is shown as unknown');

  // ---------- P2 #2: the approved plan is stored and shown completely ----------
  const plan = await fs.readFile(new URL('./fixtures/ktm-approved-plan.md', import.meta.url), 'utf8');
  const c = await project('plan', 'План KTM');
  { const d = db(); d.prepare('UPDATE project_tasks SET plan_md = ? WHERE id = ?').run(plan, c.task.id); d.close(); }
  await api(`${c.prefix}/agent/execute`, 'POST', { runId: c.runId }, 202);
  const planned = await until(async () => { const s = await state(c); return s.run.progress.planSteps?.length && s; }, 'plan steps stored');
  const steps = planned.run.progress.planSteps;
  assert.ok(steps.length >= 65);
  assert.equal(steps.filter((step) => step.kind === 'criterion').length, 5);
  assert.ok(steps.every((step) => step.state !== 'done'), 'nothing is completed without confirmed results');
  assert.equal((await api(`${c.prefix}/agent/runs/${c.runId}`)).task.plan_md, plan, 'the saved plan text is byte-identical');
  await api(`${c.prefix}/agent/stop`, 'POST', { runId: c.runId }, 202).catch(() => {});

  console.log('Agent hardening: legacy runs, worker crash, receipt tokens and full plan verified.');
} catch (error) {
  console.error(log);
  throw error;
} finally {
  for (const proc of strays) { try { proc.kill('SIGKILL'); } catch { /* ignore */ } }
  await wait(500);
  for (const dir of ['crash', 'legacy', 'plan']) {
    const worktrees = await fs.readdir(path.join(data, 'worktrees')).catch(() => []);
    for (const name of worktrees) {
      const { processes } = await worktreeProcesses(path.join(data, 'worktrees', name));
      for (const proc of processes) { try { process.kill(proc.pid, 'SIGKILL'); } catch { /* ignore */ } }
    }
    void dir;
  }
  if (studio.exitCode === null) { const closing = once(studio, 'exit'); studio.kill('SIGTERM'); await closing; }
  catalog.close();
  await fs.rm(root, { force: true, recursive: true });
}
