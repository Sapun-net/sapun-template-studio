// Isolated build and preview for React / Next / Vite / Tailwind templates.
//
// A template is unpacked outside the studio tree, dependencies are installed and
// built in its own directory, and the result is served on its own port. Nothing
// from the template runs inside the studio origin.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DATA = process.env.STUDIO_DATA_DIR ? path.join(process.env.STUDIO_DATA_DIR, 'media') : path.join(ROOT, 'data', 'media');
const PREVIEWS = path.join(DATA, 'previews');

function lsofPid(port) {
  for (const bin of ['/usr/sbin/lsof', 'lsof']) {
    try { return execFileSync(bin, ['-ti', `tcp:${port}`], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { /* нет бинаря или нет сокета */ }
  }
  return '';
}

function portBusy(port) { return lsofPid(port).length > 0; }

async function portAnswers(port) {
  try { await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) }); return true; } catch { return false; }
}

function tryBind(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    // :: конфликтует и с IPv4-listeners на macOS, в отличие от 127.0.0.1.
    srv.listen({ port, host: '::' }, () => srv.close(() => resolve(true)));
  });
}

async function freePort(start = 4310) {
  let port = start;
  while (!await tryBind(port)) port += 1;
  return port;
}

function run(cmd, args, cwd, { timeout = 300000, log = [] } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env: { ...process.env, CI: '1', NEXT_TELEMETRY_DISABLED: '1' } });
    let out = '';
    const push = (buf) => { out += buf.toString(); if (log.length < 400) log.push(out.slice(-400)); };
    child.stdout.on('data', push);
    child.stderr.on('data', push);
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, timeout);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
}

async function waitForUrl(url, timeout = 60000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      const res = await fetch(url, { redirect: 'manual' });
      if (res.status < 500) return true;
    } catch { /* сервер ещё поднимается */ }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return false;
}

export async function buildPreview(id, zipUrl, { browser } = {}) {
  const dir = path.join(PREVIEWS, id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const log = [];

  const res = await fetch(zipUrl, { headers: { 'user-agent': 'SAPUN-Design-Engine/1.0' } });
  if (!res.ok) throw new Error(`Не удалось скачать архив: ${res.status}`);
  const zipFile = path.join(dir, '_source.zip');
  fs.writeFileSync(zipFile, Buffer.from(await res.arrayBuffer()));
  execFileSync('unzip', ['-q', '-o', zipFile, '-d', dir], { stdio: 'pipe' });
  fs.unlinkSync(zipFile);

  const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory());
  const base = entries.length === 1 ? path.join(dir, entries[0].name) : dir;
  const pkgFile = path.join(base, 'package.json');
  if (!fs.existsSync(pkgFile)) throw new Error('В шаблоне нет package.json — это не сборной проект');
  const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
  const scripts = pkg.scripts || {};
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const framework = deps.next ? 'next' : deps.vite ? 'vite' : deps.astro ? 'astro' : deps.react ? 'react' : 'node';

  let install = null;
  if (fs.existsSync(path.join(base, 'package-lock.json'))) {
    install = await run('npm', ['ci', '--no-audit', '--no-fund'], base, { timeout: 420000, log });
    // npm ci строг к рассинхронизации lock-файла — откатываемся к обычной установке.
    if (install.code !== 0) install = await run('npm', ['install', '--no-audit', '--no-fund'], base, { timeout: 420000, log });
  } else {
    install = await run('npm', ['install', '--no-audit', '--no-fund'], base, { timeout: 420000, log });
  }
  if (install.code !== 0) throw new Error(`npm install: ${install.out.trim().split('\n').slice(-4).join(' | ').slice(0, 500)}`);

  if (scripts.build) {
    const build = await run('npm', ['run', 'build'], base, { timeout: 420000, log });
    if (build.code !== 0) throw new Error(`npm run build: ${build.out.trim().split('\n').slice(-5).join(' | ').slice(0, 600)}`);
  }

  const port = await freePort(4310);
  let cmd = 'npx';
  let args = [];
  if (framework === 'next') { args = ['next', 'start', '-p', String(port)]; }
  else if (framework === 'astro') { args = ['astro', 'preview', '--port', String(port), '--host', '127.0.0.1']; }
  else if (scripts.start && !/node server\.js/.test(scripts.start)) { args = ['npm', 'run', 'start', '--', '--port', String(port)]; cmd = 'npm'; }
  else if (fs.existsSync(path.join(base, 'dist'))) { args = ['serve', '-s', 'dist', '-l', String(port)]; }
  else throw new Error('Не удалось определить команду запуска (нет next/astro/dist)');

  const server = spawn(cmd, args, { cwd: base, env: { ...process.env, PORT: String(port), CI: '1', NEXT_TELEMETRY_DISABLED: '1' }, detached: false });
  const serverLog = [];
  server.stdout.on('data', (b) => serverLog.push(b.toString()));
  server.stderr.on('data', (b) => serverLog.push(b.toString()));

  const url = `http://127.0.0.1:${port}`;
  const ready = await waitForUrl(url);
  // Порт был свободен на момент выбора; если наш процесс сразу завершился — порт занял кто-то другой.
  if (!ready || server.exitCode !== null) {
    server.kill('SIGKILL');
    throw new Error(ready ? `Процесс превью завершился (код ${server.exitCode}) — порт ${port} занят` : 'Сервер предпросмотра не ответил');
  }

  const shots = {};
  if (browser) {
    const page = await browser.newPage();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
      await page.waitForTimeout(2500);
      const name = `preview-${id}-${width}.png`;
      await page.screenshot({ path: path.join(PREVIEWS, name), fullPage: false });
      shots[width === 1440 ? 'desktop' : 'mobile'] = `/media/previews/${name}`;
    }
    await page.close();
  }

  const rec = {
    id,
    dir: base,
    framework,
    pid: server.pid,
    port,
    url,
    // Превью живёт на собственном порту — это отдельный origin, а не путь студии.
    builtAt: new Date().toISOString(),
    scripts: Object.keys(scripts),
    shots,
    log: serverLog.join('').slice(-1200),
  };
  fs.writeFileSync(path.join(PREVIEWS, `${id}.json`), JSON.stringify(rec, null, 2));
  return rec;
}

export function stopPreview(id) {
  const file = path.join(PREVIEWS, `${id}.json`);
  if (!fs.existsSync(file)) return { ok: false };
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  try { process.kill(rec.pid, 'SIGTERM'); } catch { /* уже остановлен */ }
  return { ok: true, port: rec.port };
}

export function listPreviews() {
  if (!fs.existsSync(PREVIEWS)) return [];
  return fs.readdirSync(PREVIEWS).filter((f) => f.endsWith('.json') && !f.startsWith('preview-'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(PREVIEWS, f), 'utf8')));
}
