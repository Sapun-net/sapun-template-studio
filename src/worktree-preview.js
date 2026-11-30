import { studioPython } from './host-runtime.js';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DATA_DIR, ensureDir, nowIso } from './util.js';
import { detectStack } from './runtime.js';

/**
 * Worktree preview is intentionally separate from Local Runtime:
 * - it never writes to the source working tree or SQLite runtime rows;
 * - it serves only an AI review branch/worktree;
 * - it only accepts worktrees below STUDIO_DATA_DIR/worktrees.
 * The owner must explicitly ask for this preview after reviewing a run.
 */
const previews = new Map();
const PORT_START = 4900;
const PORT_END = 4999;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function isWorktree(dir) {
  const root = path.resolve(DATA_DIR, 'worktrees');
  const rel = path.relative(root, path.resolve(dir));
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function env(workdir) {
  const home = path.join(workdir, '.preview-home');
  ensureDir(home);
  return {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: home,
    TMPDIR: process.env.TMPDIR || '/tmp',
    LANG: process.env.LANG || 'en_US.UTF-8',
    LC_ALL: process.env.LC_ALL || 'en_US.UTF-8',
    npm_config_cache: path.join(home, '.npm'),
    NEXT_TELEMETRY_DISABLED: '1',
    NODE_ENV: 'development',
    NO_COLOR: '1',
  };
}

async function freePort() {
  for (let port = PORT_START; port <= PORT_END; port += 1) {
    const free = await new Promise((resolve) => {
      const server = net.createServer();
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
    });
    if (free) return port;
  }
  throw new Error('Нет свободного порта для preview AI-изменений');
}

function spawnLogged(command, args, cwd, log) {
  const child = spawn(command, args, { cwd, env: env(cwd), stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  const capture = (buf) => {
    const text = buf.toString().trim();
    if (text) log(text.slice(0, 3000));
  };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  return child;
}

async function runInstall(dir, stack, log) {
  log(`Устанавливаю зависимости для preview (${stack.id})`);
  const child = spawnLogged('npm', [...(stack.install || ['install']), '--no-audit', '--no-fund'], dir, log);
  const result = await new Promise((resolve) => {
    const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ } resolve({ code: null, timeout: true }); }, 15 * 60 * 1000);
    child.on('exit', (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
    child.on('error', (err) => { clearTimeout(timer); resolve({ code: null, error: err.message }); });
  });
  if (result.timeout) throw new Error('Установка зависимостей preview не завершилась за 15 минут');
  if (result.code !== 0) throw new Error(`Установка зависимостей preview завершилась с ошибкой (${result.signal || result.code || result.error})`);
}

async function waitReady(url, child, log) {
  const deadline = Date.now() + 120_000;
  let last = '';
  while (Date.now() < deadline) {
    if (child.exitCode !== null && child.exitCode !== undefined) throw new Error(`Preview завершился до готовности (exit ${child.exitCode})`);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2500), redirect: 'follow' });
      const text = await res.text();
      if (res.ok && text.trim().length > 30) { log(`Preview отвечает: HTTP ${res.status}`); return; }
      last = `HTTP ${res.status}`;
    } catch (err) { last = err.message; }
    await sleep(600);
  }
  throw new Error(`Preview не ответил за 120 секунд: ${last}`);
}

export async function startWorktreePreview({ runId, worktree }) {
  const dir = path.resolve(String(worktree || ''));
  if (!isWorktree(dir)) throw new Error('Preview разрешён только для worktree внутри STUDIO_DATA_DIR/worktrees');
  if (!fs.existsSync(dir)) throw new Error('Worktree AI-изменений не найден');
  const existing = previews.get(runId);
  if (existing) {
    try {
      const res = await fetch(existing.url, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return existing;
    } catch { /* restart */ }
    await stopWorktreePreview(runId);
  }
  const stack = detectStack(dir);
  if (!stack.supported) throw new Error(stack.reason || 'Стек preview не поддерживается');
  const logs = [];
  const log = (message) => logs.push({ at: nowIso(), message: String(message).slice(0, 4000) });
  if (stack.id !== 'static' && !fs.existsSync(path.join(dir, 'node_modules'))) {
    await runInstall(dir, stack, log);
  }
  let command;
  let args;
  const port = await freePort();
  if (stack.id === 'next') {
    const bin = path.join(dir, 'node_modules', 'next', 'dist', 'bin', 'next');
    if (!fs.existsSync(bin)) throw new Error('Next.js не установлен в worktree');
    command = process.execPath; args = [bin, 'dev', '-H', '127.0.0.1', '-p', String(port)];
  } else if (stack.id === 'vite') {
    const bin = path.join(dir, 'node_modules', 'vite', 'bin', 'vite.js');
    if (!fs.existsSync(bin)) throw new Error('Vite не установлен в worktree');
    command = process.execPath; args = [bin, '--host', '127.0.0.1', '--port', String(port), '--strictPort'];
  } else {
    command = studioPython(); args = ['-m', 'http.server', String(port), '--bind', '127.0.0.1', '--directory', dir];
  }
  log(`Запускаю ${stack.label} на http://127.0.0.1:${port}`);
  const child = spawnLogged(command, args, dir, log);
  const info = { runId, worktree: dir, stack: stack.id, stackLabel: stack.label, port, url: `http://127.0.0.1:${port}/`, pid: child.pid, startedAt: nowIso(), logs };
  previews.set(runId, info);
  try {
    await waitReady(info.url, child, log);
    return info;
  } catch (err) {
    await stopWorktreePreview(runId);
    throw err;
  }
}

export async function stopWorktreePreview(runId) {
  const info = previews.get(runId);
  if (!info) return false;
  try { process.kill(-info.pid, 'SIGTERM'); } catch { /* gone */ }
  await sleep(500);
  try { process.kill(-info.pid, 'SIGKILL'); } catch { /* gone */ }
  previews.delete(runId);
  return true;
}

export function getWorktreePreview(runId) {
  return previews.get(runId) || null;
}

export function listWorktreePreviews() {
  return [...previews.values()];
}

export async function stopAllWorktreePreviews() {
  await Promise.all([...previews.keys()].map((id) => stopWorktreePreview(id)));
}
