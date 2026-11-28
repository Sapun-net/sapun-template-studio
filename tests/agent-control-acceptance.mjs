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
import { chromium } from 'playwright-core';

const exec = promisify(execFile);
const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sapun-agent-control-')));
const bin = fileURLToPath(new URL('./fixtures/studio-hermes.mjs', import.meta.url));
const serverFile = fileURLToPath(new URL('../src/server.js', import.meta.url));
const out = process.env.STUDIO_TEST_SCREENSHOTS;
if (out) await fs.mkdir(out, { recursive: true });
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
let browser;
let fixtureLog = '';
let pendingStop;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchApi(resource, method = 'GET', body, expected = 200) {
  const response = await fetch(url + resource, { method, headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json();
  assert.equal(response.status, expected, `${method} ${resource} ${result.error || ''}`);
  return result;
}

async function startStudio() {
  studio = spawn(process.execPath, [serverFile], { stdio: ['ignore', 'pipe', 'pipe'], env: {
    ...process.env, PORT: String(port), HOST: '127.0.0.1', STUDIO_DATA_DIR: data, HERMES_HOME: hermesHome,
    HERMES_BIN: bin, STUDIO_HERMES_BRIDGE: bin,
    STUDIO_DEEPSEEK_MODELS_URL: `http://127.0.0.1:${catalog.address().port}/models`,
  } });
  studio.stdout.on('data', (chunk) => { fixtureLog += chunk; });
  studio.stderr.on('data', (chunk) => { fixtureLog += chunk; });
  for (let index = 0; index < 50; index++) {
    try { await fetchApi('/api/projects'); return; }
    catch { await wait(100); }
  }
  throw new Error(fixtureLog || 'Studio failed to start');
}

async function stopStudio() {
  if (studio && studio.exitCode === null) {
    const closing = once(studio, 'exit');
    studio.kill('SIGTERM');
    await closing;
  }
}

async function project(name, description) {
  const repo = path.join(root, name);
  await fs.mkdir(path.join(repo, 'site'), { recursive: true });
  await fs.writeFile(path.join(repo, 'site/index.html'), '<h1>Проверка студии</h1>\n');
  await fs.writeFile(path.join(repo, '.gitignore'), '.fixture/\n');
  await exec('git', ['init', '-q', repo]);
  await exec('git', ['-C', repo, 'config', 'user.email', 'studio-test@example.test']);
  await exec('git', ['-C', repo, 'config', 'user.name', 'Studio Test']);
  await exec('git', ['-C', repo, 'add', '.']);
  await exec('git', ['-C', repo, 'commit', '-qm', 'fixture']);
  const { project: created } = await fetchApi('/api/projects', 'POST', { name, brief_text: 'Локальная проверка журнала и остановки Studio' }, 201);
  const prefix = `/api/projects/${created.id}`;
  await fetchApi(prefix + '/repo', 'POST', { repoPath: repo });
  await fetchApi(prefix + '/memory/init', 'POST');
  const { task } = await fetchApi(prefix + '/tasks', 'POST', { title: description, description }, 201);
  return { prefix, href: `${url}/#/p/${created.id}/ai?task=${task.id}`, repo, task };
}

async function screenshot(page, name) {
  if (out) await page.locator('#agent-current-run').screenshot({ path: path.join(out, name + '.png') });
}

async function browserPlan(page, href) {
  await page.goto(href);
  await page.locator('#agent-plan-btn').click();
  await page.locator('#agent-approve').waitFor();
  await page.locator('#agent-approve').click();
  await page.locator('#agent-execute').waitFor();
  return page.locator('.agent-run').getAttribute('data-run-id');
}

try {
  await startStudio();
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1360, height: 1000 }, locale: 'ru-RU', timezoneId: 'Asia/Tbilisi' });
  let page = await context.newPage();
  const pageErrors = [];
  const listen = () => page.on('pageerror', (error) => pageErrors.push(error.message));
  listen();
  const item = await project('Локальный проект', 'Проверка сохранения изменений');
  const runId = await browserPlan(page, item.href);
  const state = () => fetchApi(item.prefix + '/agent/runs/' + runId);
  await page.locator('#agent-execute').click();
  await page.locator('[data-agent-resume]').waitFor();
  await screenshot(page, '01-error');
  const failed = await state();
  assert.equal(failed.run.status, 'ERROR');
  const worktree = failed.run.worktree;
  const fixtureState = async () => JSON.parse(await fs.readFile(path.join(worktree, '.fixture/attempt.json'), 'utf8'));
  assert.match(await fs.readFile(path.join(worktree, 'site/index.html'), 'utf8'), /Попытка 1/);
  await page.locator('[data-agent-resume]').click();
  pendingStop = { prefix: item.prefix, runId };
  await page.locator('.agent-status-line').getByText('Ожидает ответа AI-модели').waitFor();
  assert.equal(await page.locator('.agent-execution-error').count(), 0);
  await page.locator('#agent-stop').waitFor();
  const waiting = await state();
  assert.equal(waiting.run.attempts.length, 3);
  assert.equal(waiting.run.error, '');
  assert.ok(waiting.run.progress.last_progress_at);
  assert.equal(waiting.run.worktree, worktree);
  assert.ok((await fixtureState()).resumed);
  await screenshot(page, '02-waiting-model');
  await fetchApi(item.prefix + '/agent/resume', 'POST', { runId }, 409);
  await page.reload();
  await page.locator('#agent-stop').waitFor();
  await page.close();
  await stopStudio();
  await startStudio();
  page = await context.newPage();
  listen();
  await page.goto(item.href);
  await page.locator('#agent-stop').waitFor();
  assert.equal((await state()).run.attempt.id, waiting.run.attempt.id);
  await page.locator('#agent-stop').click();
  await page.getByRole('button', { name: 'Останавливается…' }).waitFor();
  await screenshot(page, '03-stopping');
  await page.locator('.agent-status-line').getByText('Работа остановлена').waitFor();
  await screenshot(page, '04-stopped');
  pendingStop = null;
  const stopped = await state();
  assert.equal(stopped.run.status, 'STOPPED');
  assert.equal(stopped.run.attempt.metrics.settlementConfirmed, true);
  assert.equal(stopped.task.status, 'APPROVED');
  assert.match(stopped.task.plan_md, /npm test/);
  const countAtStop = (await fixtureState()).calls;
  await wait(1000);
  assert.equal((await fixtureState()).calls, countAtStop);
  assert.match(await fs.readFile(path.join(worktree, 'site/index.html'), 'utf8'), /Попытка 2/);
  await page.locator('[data-agent-resume]').click();
  await page.locator('.agent-status-line').getByText('Тестирование').waitFor();
  await screenshot(page, '05-testing');
  await page.locator('#agent-accept').waitFor();
  await screenshot(page, '06-ready-for-review');
  const done = await state();
  assert.equal(done.run.status, 'REVIEW');
  assert.ok(done.run.commit_sha);
  assert.equal(done.run.worktree, worktree);
  assert.equal(done.run.attempts.length, 4);
  assert.equal(done.run.progress.planSteps.find((step) => step.commands.includes('npm test')).state, 'done');
  assert.match(await fs.readFile(path.join(worktree, 'site/index.html'), 'utf8'), /Попытка 3/);
  assert.doesNotMatch(await fs.readFile(path.join(item.repo, 'site/index.html'), 'utf8'), /Попытка/);

  const disconnected = await project('Потеря связи', 'DISCONNECT_FIXTURE');
  const lostId = await browserPlan(page, disconnected.href);
  await page.locator('#agent-execute').click();
  await page.locator('.agent-status-line').getByText(/состояние не подтверждены/i).waitFor();
  await screenshot(page, '07-unconfirmed');
  const lost = await fetchApi(disconnected.prefix + '/agent/runs/' + lostId);
  assert.equal(lost.run.status, 'UNCONFIRMED');
  assert.equal(lost.run.attempt.ownership_released, 0);
  assert.equal(await page.locator('[data-agent-resume]').count(), 0);
  await fetchApi(disconnected.prefix + '/agent/resume', 'POST', { runId: lostId }, 409);
  assert.deepEqual(pageErrors, []);
  console.log('Agent control: browser, SQLite, worktree, restart, resume, stop, settlement and loss verified.');
} catch (error) {
  if (out && browser) {
    const page = browser.contexts()[0]?.pages().at(-1);
    await page?.screenshot({ path: path.join(out, 'failed-check.png') }).catch(() => {});
  }
  console.error(fixtureLog);
  throw error;
} finally {
  if (pendingStop) {
    await fetchApi(pendingStop.prefix + '/agent/stop', 'POST', { runId: pendingStop.runId }, 202).catch(() => {});
    await wait(3200);
  }
  await browser?.close();
  await stopStudio();
  catalog.close();
  await fs.rm(root, { force: true, recursive: true });
}
