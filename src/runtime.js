import { studioPython } from './host-runtime.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { getRuntime, saveRuntime, updateRuntime } from './db.js';
import { ensureDir, nowIso } from './util.js';

/**
 * Local Runtime Manager.
 *
 * It only manages processes it starts itself. No shell command from the UI is
 * forwarded to the host shell, and third-party dependency/install scripts are
 * allowed only after the owner's explicit one-time consent.
 */

const HOST = '127.0.0.1';
const PORT_START = 4400;
const PORT_END = 4899;
const READY_TIMEOUT_MS = 150_000;
const INSTALL_TIMEOUT_MS = 900_000;
const processes = new Map();
const locks = new Map();

const STACK_LABELS = {
  next: 'Next.js',
  vite: 'Vite / React',
  static: 'Статический HTML',
  unsupported: 'Неподдерживаемый стек',
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cleanEnv(workdir) {
  const base = {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    TMPDIR: process.env.TMPDIR || '/tmp',
    LANG: process.env.LANG || 'en_US.UTF-8',
    LC_ALL: process.env.LC_ALL || 'en_US.UTF-8',
    HOME: path.join(workdir, '.runtime-home'),
    npm_config_cache: path.join(workdir, '.runtime-home', '.npm'),
    NEXT_TELEMETRY_DISABLED: '1',
    NODE_ENV: 'development',
  };
  ensureDir(base.HOME);
  ensureDir(base.npm_config_cache);
  return base;
}

export function detectStack(dir) {
  const exists = (p) => fs.existsSync(p);
  if (!exists(dir)) {
    return { id: 'unsupported', label: STACK_LABELS.unsupported, supported: false, reason: 'Рабочая папка проекта не найдена' };
  }
  const pkgPath = path.join(dir, 'package.json');
  let pkg = null;
  try { pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')); } catch { /* static or invalid */ }
  if (pkg) {
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    if (deps.next) {
      return {
        id: 'next', label: STACK_LABELS.next, supported: true, packageManager: pkg.packageManager || 'npm',
        install: exists(path.join(dir, 'package-lock.json')) ? ['ci'] : ['install'],
        command: 'next', reason: '',
      };
    }
    if (deps.vite || /\bvite\b/i.test(String(pkg.scripts?.dev || ''))) {
      return { id: 'vite', label: STACK_LABELS.vite, supported: true, packageManager: pkg.packageManager || 'npm', install: exists(path.join(dir, 'package-lock.json')) ? ['ci'] : ['install'], command: 'vite', reason: '' };
    }
    if (pkg.scripts?.dev || pkg.scripts?.start) {
      return { id: 'unsupported', label: STACK_LABELS.unsupported, supported: false, reason: 'В package.json нет поддерживаемого Next.js или Vite-адаптера. Запуск остановлен, чтобы не выдавать неизвестный процесс за preview.' };
    }
  }
  if (exists(path.join(dir, 'index.html'))) {
    return { id: 'static', label: STACK_LABELS.static, supported: true, command: 'static', reason: '' };
  }
  return { id: 'unsupported', label: STACK_LABELS.unsupported, supported: false, reason: 'Не найден package.json с Next.js/Vite и нет index.html. Нужна интеграция проекта.' };
}

function runtimeDir(build) {
  const dir = build?.meta?.runtime_dir || build?.meta?.site_dir;
  if (!dir) throw new Error('У сборки нет папки проекта');
  const resolved = path.resolve(dir);
  const workspace = build?.workspace_path ? path.resolve(build.workspace_path) : '';
  if (!workspace) throw new Error('У сборки нет workspace');
  const rel = path.relative(workspace, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Папка runtime находится вне workspace проекта');
  }
  return resolved;
}

function dependencyHash(dir) {
  const hash = crypto.createHash('sha256');
  for (const name of ['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock']) {
    const file = path.join(dir, name);
    try {
      hash.update(name);
      hash.update(fs.readFileSync(file));
    } catch { /* absent */ }
  }
  return hash.digest('hex');
}

function installMarker(dir) {
  return path.join(dir, '.sapun-runtime.json');
}

function readInstallMarker(dir) {
  try { return JSON.parse(fs.readFileSync(installMarker(dir), 'utf8')); } catch { return null; }
}

function writeInstallMarker(dir, value) {
  fs.writeFileSync(installMarker(dir), JSON.stringify(value, null, 2));
}

async function freePort() {
  for (let port = PORT_START; port <= PORT_END; port += 1) {
    const free = await new Promise((resolve) => {
      const server = net.createServer();
      server.once('error', () => resolve(false));
      server.listen(port, HOST, () => server.close(() => resolve(true)));
    });
    if (free) return port;
  }
  throw new Error('Нет свободного локального порта в диапазоне 4400–4899');
}

function appendLog(state, message, step = 'runtime') {
  const entry = { at: nowIso(), step, message: String(message || '').slice(0, 4000) };
  state.logs.push(entry);
  if (state.logs.length > 300) state.logs.splice(0, state.logs.length - 300);
  try { state.onLog?.(entry); } catch { /* logging must not stop runtime */ }
  try { updateRuntime(state.build.id, { log_json: state.logs }); } catch { /* DB recovery */ }
  return entry;
}

function commandLine(pid) {
  if (!pid || !Number.isInteger(Number(pid))) return '';
  try {
    return execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).trim();
  } catch { return ''; }
}

function processGroupAlive(pid) {
  if (!pid) return false;
  try { process.kill(-pid, 0); return true; } catch { return false; }
}

function killGroup(pid, signal) {
  if (!pid) return;
  try { process.kill(-pid, signal); } catch { /* already gone */ }
}

async function runInstaller(dir, stack, state) {
  const args = [...(stack.install || ['install']), '--no-audit', '--no-fund'];
  appendLog(state, `Устанавливаю зависимости (${stack.id}, ${args.join(' ')}) — один раз для этой версии`, 'install');
  const child = spawn('npm', args, {
    cwd: dir,
    env: cleanEnv(dir),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  child.stdout.on('data', (d) => appendLog(state, d.toString().trim(), 'install'));
  child.stderr.on('data', (d) => appendLog(state, d.toString().trim(), 'install'));
  const exit = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      killGroup(child.pid, 'SIGTERM');
      resolve({ code: null, signal: 'timeout' });
    }, INSTALL_TIMEOUT_MS);
    child.on('exit', (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
    child.on('error', (err) => { clearTimeout(timer); resolve({ code: null, signal: err.message }); });
  });
  if (exit.code !== 0) {
    throw new Error(`Не удалось установить зависимости (${exit.signal || `exit ${exit.code}`}). Посмотрите журнал запуска; повторная попытка разрешена.`);
  }
  appendLog(state, 'Зависимости установлены', 'install');
}

async function waitForReady(url, state, child) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let lastError = '';
  while (Date.now() < deadline) {
    if (child?.exitCode !== null && child?.exitCode !== undefined) {
      throw new Error(`Процесс завершился до готовности (exit ${child.exitCode}). ${lastError || 'Смотрите журнал.'}`);
    }
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: 'follow' });
      const text = await res.text();
      if (res.status >= 200 && res.status < 400 && text.trim().length > 60 && !/Internal Server Error/i.test(text)) {
        appendLog(state, `HTTP ${res.status} — сайт отвечает`, 'ready');
        return;
      }
      lastError = `HTTP ${res.status}; страница ещё не готова`;
    } catch (err) {
      lastError = err.name === 'AbortError' ? 'таймаут ответа' : err.message;
    }
    await sleep(700);
  }
  throw new Error(`Сайт не ответил за ${Math.round(READY_TIMEOUT_MS / 1000)} секунд. ${lastError}`);
}

function startCommand(dir, stack, port) {
  if (stack.id === 'next') {
    const bin = path.join(dir, 'node_modules', 'next', 'dist', 'bin', 'next');
    if (!fs.existsSync(bin)) throw new Error('Next.js установлен не полностью: не найден node_modules/next');
    return { command: process.execPath, args: [bin, 'dev', '-H', HOST, '-p', String(port)] };
  }
  if (stack.id === 'vite') {
    const bin = path.join(dir, 'node_modules', 'vite', 'bin', 'vite.js');
    if (!fs.existsSync(bin)) throw new Error('Vite установлен не полностью: не найден node_modules/vite');
    return { command: process.execPath, args: [bin, '--host', HOST, '--port', String(port), '--strictPort'] };
  }
  if (stack.id === 'static') {
    return { command: studioPython(), args: ['-m', 'http.server', String(port), '--bind', HOST, '--directory', dir] };
  }
  throw new Error(`Нет адаптера запуска для стека ${stack.id}`);
}

export function describeRuntime(build) {
  const dir = runtimeDir(build);
  const stack = detectStack(dir);
  const rt = getRuntime(build.id);
  const authorized = Boolean(rt?.authorized_at);
  return {
    buildId: build.id,
    projectId: build.project_id,
    workspace: build.workspace_path,
    runtimeDir: dir,
    stack: stack.id,
    stackLabel: stack.label,
    supported: stack.supported,
    reason: stack.reason || '',
    status: rt?.status || (stack.supported ? 'READY' : 'UNSUPPORTED'),
    pid: rt?.pid || 0,
    port: rt?.port || 0,
    url: rt?.url || '',
    authorized,
    requiresAuthorization: stack.supported && !authorized,
    installedAt: rt?.installed_at || '',
    startedAt: rt?.started_at || '',
    stoppedAt: rt?.stopped_at || '',
    error: rt?.error || '',
    logs: rt?.logs || [],
  };
}

async function doStart(build, { authorized = false, onLog } = {}) {
  const dir = runtimeDir(build);
  const stack = detectStack(dir);
  if (!stack.supported) {
    saveRuntime({ projectId: build.project_id, buildId: build.id, stack: stack.id, status: 'UNSUPPORTED', error: stack.reason });
    throw new Error(stack.reason);
  }
  let rt = getRuntime(build.id);
  if (!rt) rt = saveRuntime({ projectId: build.project_id, buildId: build.id, stack: stack.id, status: 'READY' });
  if (!rt.authorized_at && !authorized) {
    saveRuntime({ projectId: build.project_id, buildId: build.id, stack: stack.id, status: 'AUTHORIZATION_REQUIRED', error: '' });
    const err = new Error('Требуется однократное разрешение на запуск зависимостей и скриптов выбранного шаблона.');
    err.code = 'AUTHORIZATION_REQUIRED';
    throw err;
  }
  if (!rt.authorized_at) {
    rt = saveRuntime({ projectId: build.project_id, buildId: build.id, stack: stack.id, status: 'READY', authorizedAt: nowIso(), logs: rt.logs || [] });
  }

  // A previous call may have been interrupted between writing STARTING and spawn.
  if (processes.has(build.id)) return describeRuntime(build);

  // If the studio was restarted while a runtime was still healthy, do not
  // start a duplicate process on another port. Adopt it for read-only status;
  // stop/restart can still terminate it through the recorded PID.
  if (rt.status === 'RUNNING' && rt.url) {
    try {
      const res = await fetch(rt.url, { signal: AbortSignal.timeout(2500) });
      if (res.ok) return describeRuntime(build);
    } catch { /* stale record — continue with a fresh start */ }
    updateRuntime(build.id, { status: 'STOPPED', pid: 0, stopped_at: nowIso(), error: 'Предыдущий процесс не отвечает' });
    rt = getRuntime(build.id);
  }

  const state = {
    build, dir, stack, logs: [...(rt.logs || [])], onLog, child: null,
  };
  try {
    const hash = dependencyHash(dir);
    const marker = readInstallMarker(dir);
    const nodeModules = fs.existsSync(path.join(dir, 'node_modules'));
    if (stack.id !== 'static' && (!nodeModules || marker?.hash !== hash)) {
      updateRuntime(build.id, { status: 'INSTALLING', error: '', log_json: state.logs });
      await runInstaller(dir, stack, state);
      writeInstallMarker(dir, { hash, installed_at: nowIso(), stack: stack.id });
      updateRuntime(build.id, { status: 'STARTING', install_hash: hash, installed_at: nowIso(), log_json: state.logs });
    } else {
      appendLog(state, stack.id === 'static' ? 'Статический проект: зависимости не требуются' : 'Зависимости уже установлены — повторная установка не нужна', 'install');
      updateRuntime(build.id, { status: 'STARTING', install_hash: stack.id === 'static' ? '' : hash, log_json: state.logs });
    }

    const port = await freePort();
    const { command, args } = startCommand(dir, stack, port);
    appendLog(state, `Запускаю ${stack.label} на http://${HOST}:${port}`, 'start');
    const child = spawn(command, args, {
      cwd: dir,
      env: cleanEnv(dir),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    state.child = child;
    processes.set(build.id, state);
    child.stdout.on('data', (d) => appendLog(state, d.toString().trim(), 'server'));
    child.stderr.on('data', (d) => appendLog(state, d.toString().trim(), 'server'));
    child.on('error', (err) => {
      appendLog(state, `Ошибка процесса: ${err.message}`, 'error');
    });
    child.on('exit', (code, signal) => {
      const current = processes.get(build.id);
      if (current === state) processes.delete(build.id);
      if (!state.stopping) {
        updateRuntime(build.id, {
          status: code === 0 ? 'STOPPED' : 'ERROR',
          pid: 0,
          stopped_at: nowIso(),
          error: code === 0 ? '' : `Процесс завершился (${signal || `exit ${code}`}). Смотрите журнал.`,
          log_json: state.logs,
        });
      }
    });

    const url = `http://${HOST}:${port}/`;
    updateRuntime(build.id, { status: 'STARTING', pid: child.pid, port, url, started_at: nowIso(), stopped_at: '', error: '', log_json: state.logs });
    await waitForReady(url, state, child);
    updateRuntime(build.id, { status: 'RUNNING', pid: child.pid, port, url, error: '', log_json: state.logs });
    appendLog(state, `Готово: ${url}`, 'ready');
    return describeRuntime(build);
  } catch (err) {
    if (state.child) {
      state.stopping = true;
      killGroup(state.child.pid, 'SIGTERM');
      await sleep(800);
      killGroup(state.child.pid, 'SIGKILL');
      processes.delete(build.id);
    }
    updateRuntime(build.id, {
      status: 'ERROR',
      pid: 0,
      error: err.message,
      stopped_at: nowIso(),
      log_json: state.logs,
    });
    throw err;
  }
}

export async function startRuntime(build, opts = {}) {
  const key = build.id;
  if (locks.has(key)) return locks.get(key);
  const promise = doStart(build, opts).finally(() => locks.delete(key));
  locks.set(key, promise);
  return promise;
}

export async function stopRuntime(build, { onLog } = {}) {
  const state = processes.get(build.id);
  const rt = getRuntime(build.id);
  const logs = [...(rt?.logs || [])];
  const log = (message) => {
    const entry = { at: nowIso(), step: 'runtime', message };
    logs.push(entry);
    try { onLog?.(entry); } catch { /* noop */ }
  };
  if (state?.child) {
    state.stopping = true;
    log(`Останавливаю ${state.stack.label}`);
    killGroup(state.child.pid, 'SIGTERM');
    for (let i = 0; i < 20 && processGroupAlive(state.child.pid); i += 1) await sleep(150);
    if (processGroupAlive(state.child.pid)) {
      log('Мягкая остановка не завершилась, завершаю процесс');
      killGroup(state.child.pid, 'SIGKILL');
    }
    processes.delete(build.id);
  } else if (rt?.pid && processGroupAlive(rt.pid)) {
    // Reconcile a process adopted after Studio restart. Only stop it when its
    // command line still points at this workspace; never kill an unrelated PID.
    const cmd = commandLine(rt.pid);
    if (cmd.includes(rt.workspace || '') || cmd.includes(rt.url || '')) {
      log('Останавливаю ранее запущенный процесс этого проекта');
      killGroup(rt.pid, 'SIGTERM');
      await sleep(800);
      if (processGroupAlive(rt.pid)) killGroup(rt.pid, 'SIGKILL');
    }
  }
  updateRuntime(build.id, { status: 'STOPPED', pid: 0, stopped_at: nowIso(), error: '', log_json: logs });
  return describeRuntime(build);
}

export async function restartRuntime(build, opts = {}) {
  await stopRuntime(build, { onLog: opts.onLog });
  return startRuntime(build, { ...opts, authorized: true });
}

export async function reconcileRuntimes(runtimes = []) {
  const result = [];
  for (const rt of runtimes) {
    if (!['RUNNING', 'STARTING', 'INSTALLING'].includes(rt.status)) continue;
    if (processes.has(rt.build_id)) continue;
    let alive = false;
    try {
      if (rt.url) {
        const res = await fetch(rt.url, { signal: AbortSignal.timeout(2500) });
        alive = res.ok;
      }
    } catch { /* not alive */ }
    if (alive && rt.pid && processGroupAlive(rt.pid)) {
      result.push({ ...rt, status: 'RUNNING', reconciled: true });
    } else {
      updateRuntime(rt.build_id, {
        status: 'STOPPED', pid: 0, stopped_at: nowIso(),
        error: 'Studio была перезапущена; предыдущий процесс больше не отвечает. Нажмите «Запустить проект» ещё раз.',
      });
      result.push({ ...rt, status: 'STOPPED', reconciled: true });
    }
  }
  return result;
}

export async function stopAllRuntimes() {
  for (const [buildId, state] of processes) {
    state.stopping = true;
    killGroup(state.child.pid, 'SIGTERM');
    processes.delete(buildId);
  }
}
