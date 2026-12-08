// Isolated build and run for third-party templates.
//
// Install, build and serve happen inside a disposable Docker container: no host
// home directory, no Keychain, no SAPUN repositories, no studio environment
// variables. The container writes to a named volume, so the only host path it
// ever sees is a read-only copy of the template source.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DATA = process.env.STUDIO_DATA_DIR ? path.join(process.env.STUDIO_DATA_DIR, 'media') : path.join(ROOT, 'data', 'media');
const PREVIEWS = path.join(DATA, 'previews');
const IMAGE = process.env.STUDIO_SANDBOX_IMAGE || 'node:22.23.4-bookworm';

const DOCKER = ['/opt/homebrew/bin/docker', '/usr/local/bin/docker', 'docker'].find((p) => {
  try { execFileSync(p, ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
});

export function sandboxAvailable() {
  if (!DOCKER) return { ok: false, reason: 'Docker не найден' };
  try {
    execFileSync(DOCKER, ['info', '--format', '{{.ServerVersion}}'], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 });
    return { ok: true, runtime: 'docker', image: IMAGE };
  } catch {
    return { ok: false, reason: 'Docker-демон не отвечает' };
  }
}

function docker(args, { timeout = 900000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(DOCKER, args);
    let out = '';
    child.stdout.on('data', (b) => { out += b.toString(); });
    child.stderr.on('data', (b) => { out += b.toString(); });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
}

function tryBind(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen({ port, host: '::' }, () => srv.close(() => resolve(true)));
  });
}

function dockerPublishedPorts() {
  try {
    const out = execFileSync(DOCKER, ['ps', '--format', '{{.Ports}}']).toString();
    return new Set([...out.matchAll(/127\.0\.0\.1:(\d+)->/g)].map((m) => Number(m[1])));
  } catch { return new Set(); }
}

async function freePort(start = 4310) {
  // Docker держит опубликованный порт через свой прокси: bind-проверка его не видит.
  const used = dockerPublishedPorts();
  let port = start;
  while (used.has(port) || !await tryBind(port)) port += 1;
  return port;
}

async function waitForUrl(url, timeout = 180000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      const res = await fetch(url, { redirect: 'manual' });
      if (res.status < 500) return true;
    } catch { /* контейнер ещё поднимается */ }
    await new Promise((r) => setTimeout(r, 2500));
  }
  return false;
}

const volumeOf = (id) => `de-vol-${id}`.replace(/[^a-zA-Z0-9_.-]/g, '-').slice(0, 60);
const containerOf = (id) => `de-run-${id}`.replace(/[^a-zA-Z0-9_.-]/g, '-').slice(0, 60);

function sandboxFlags(extra = []) {
  return [
    '--user', '0:0',
    '--read-only',
    '--tmpfs', '/tmp:rw,size=2g',
    '-e', 'HOME=/tmp',
    '-e', 'npm_config_cache=/tmp/npm',
    '-e', 'CI=1',
    '-e', 'NEXT_TELEMETRY_DISABLED=1',
    '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges',
    '--pids-limit', '512',
    ...extra,
  ];
}

/* ---------------- source ---------------- */

export async function prepareSource(id, zipUrl) {
  const root = path.join(PREVIEWS, id);
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  const res = await fetch(zipUrl, { headers: { 'user-agent': 'SAPUN-Design-Engine/1.0' } });
  if (!res.ok) throw new Error(`Не удалось скачать архив: ${res.status}`);
  const zip = path.join(root, '_source.zip');
  fs.writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
  const srcDir = path.join(root, 'src');
  fs.mkdirSync(srcDir, { recursive: true });
  execFileSync('unzip', ['-q', '-o', zip, '-d', srcDir], { stdio: 'pipe' });
  fs.unlinkSync(zip);
  const entries = fs.readdirSync(srcDir, { withFileTypes: true }).filter((e) => e.isDirectory());
  const appDir = entries.length === 1 ? path.join(srcDir, entries[0].name) : srcDir;
  if (!fs.existsSync(path.join(appDir, 'package.json'))) throw new Error('В шаблоне нет package.json — это не сборной проект');
  return appDir;
}

function detectFramework(appDir) {
  const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const framework = deps.next ? 'next' : deps.astro ? 'astro' : deps.vite ? 'vite' : deps.react ? 'react' : 'node';
  return { framework, hasBuild: Boolean(pkg.scripts?.build), scripts: pkg.scripts || {} };
}

/* ---------------- volume sync ---------------- */

export function syncToVolume(volume, srcDirInput, { keepModules = false } = {}) {
  const srcDir = path.resolve(srcDirInput);
  // tar без сохранения владельца: uid хоста и контейнера не совпадают.
  const copy = 'tar -C /src -cf - . | tar -C /app -xf - --no-same-owner --overwrite';
  const cmd = keepModules ? copy : `rm -rf /app/* /app/.[!.]* 2>/dev/null; ${copy}`;
  return docker([
    'run', '--rm', ...sandboxFlags(),
    '-v', `${volume}:/app`, '-v', `${srcDir}:/src:ro`,
    IMAGE, 'sh', '-lc', cmd,
  ], { timeout: 300000 });
}

export async function buildInSandbox(id, appDir) {
  const volume = volumeOf(id);
  const info = detectFramework(appDir);
  try { execFileSync(DOCKER, ['volume', 'rm', '-f', volume], { stdio: 'ignore' }); } catch { /* volume мог не существовать */ }
  execFileSync(DOCKER, ['volume', 'create', volume], { stdio: 'ignore' });

  const sync = await syncToVolume(volume, appDir);
  if (sync.code !== 0) throw new Error(`Копирование исходников: ${sync.out.slice(-300)}`);
  const check = await docker(['run', '--rm', ...sandboxFlags(['-v', `${volume}:/app:ro`]), IMAGE, 'test', '-f', '/app/package.json'], { timeout: 60000 });
  if (check.code !== 0) throw new Error(`Исходники не попали в том: ${appDir}. Docker видит только каталоги, отданные Colima в общий доступ (домашний каталог), а не /tmp.`);

  const steps = [];
  const install = await docker(['run', '--rm', ...buildFlags(['-v', `${volume}:/app`, '-w', '/app', '--memory', '3g']),
    IMAGE, 'sh', '-lc', 'rm -rf node_modules .next && npm install --no-audit --no-fund']);
  steps.push({ step: 'install', code: install.code, tail: install.out.trim().split('\n').slice(-3).join(' | ').slice(0, 400) });
  if (install.code !== 0) throw new Error(`npm install в песочнице: ${install.out.trim().split('\n').slice(-3).join(' | ').slice(0, 400)}`);

  if (info.hasBuild) {
    const build = await docker(['run', '--rm', ...buildFlags(['-v', `${volume}:/app`, '-w', '/app', '--memory', '3g']),
      IMAGE, 'npm', 'run', 'build']);
    steps.push({ step: 'build', code: build.code, tail: build.out.trim().split('\n').slice(-3).join(' | ').slice(0, 400) });
    if (build.code !== 0) throw new Error(`сборка в песочнице: ${build.out.trim().split('\n').slice(-3).join(' | ').slice(0, 400)}`);
  }
  return { ...info, steps, volume };
}

export function cloneVolume(from, to) {
  try { execFileSync(DOCKER, ['volume', 'rm', '-f', to], { stdio: 'ignore' }); } catch { /* нет такого volume */ }
  execFileSync(DOCKER, ['volume', 'create', to], { stdio: 'ignore' });
  return docker([
    'run', '--rm', ...sandboxFlags(),
    '-v', `${from}:/from:ro`, '-v', `${to}:/to`,
    IMAGE, 'sh', '-lc', 'tar -C /from -cf - . | tar -C /to -xf - --no-same-owner --overwrite',
  ], { timeout: 600000 });
}

export async function buildInVolume(volume) {
  const build = await docker(['run', '--rm', ...buildFlags(['-v', `${volume}:/app`, '-w', '/app', '--memory', '3g']),
    IMAGE, 'npm', 'run', 'build']);
  if (build.code !== 0) throw new Error(`пересборка в песочнице: ${build.out.trim().split('\n').slice(-3).join(' | ').slice(0, 400)}`);
  return { ok: true };
}

export async function rebuildInVolume(volume, srcDir, { hasBuild = true } = {}) {
  const sync = await syncToVolume(volume, srcDir, { keepModules: true });
  if (sync.code !== 0) throw new Error(`Копирование изменённых исходников: ${sync.out.slice(-300)}`);
  if (!hasBuild) return { ok: true };
  const build = await docker(['run', '--rm', ...buildFlags(['-v', `${volume}:/app`, '-w', '/app', '--memory', '3g']),
    IMAGE, 'npm', 'run', 'build']);
  if (build.code !== 0) throw new Error(`пересборка в песочнице: ${build.out.trim().split('\n').slice(-3).join(' | ').slice(0, 400)}`);
  return { ok: true };
}

const SANDBOX_NET = 'de-sandbox';

/* Разрешённые хосты для установки зависимостей. Всё остальное прокси
   отклоняет, а прямой выход у контейнера отсутствует (внутренняя сеть). */
const ALLOWED_HOSTS = [
  'registry.npmjs.org',
  'registry.yarnpkg.com',
  'github.com',
  'codeload.github.com',
  'objects.githubusercontent.com',
  'raw.githubusercontent.com',
];

function proxyScript() {
  return `const http=require('http'),net=require('net');
const ALLOW=${JSON.stringify(ALLOWED_HOSTS)};
const deny=(s)=>{try{s.end('HTTP/1.1 403 Forbidden\\r\\n\\r\\n')}catch(e){}};
const srv=http.createServer((req,res)=>{
  let u; try{u=new URL(req.url)}catch(e){res.statusCode=400;return res.end('bad request')}
  if(!ALLOW.includes(u.hostname)){res.statusCode=403;return res.end('blocked by sandbox proxy')}
  const p=http.request({host:u.hostname,port:u.port||80,path:u.pathname+u.search,method:req.method,headers:req.headers},(r)=>{res.writeHead(r.statusCode,r.headers);r.pipe(res)});
  req.pipe(p);p.on('error',()=>{res.statusCode=502;res.end('upstream error')});
});
srv.on('connect',(req,socket,head)=>{
  const [h,port]=String(req.url).split(':');
  if(!ALLOW.includes(h)) return deny(socket);
  const up=net.connect(Number(port)||443,h,()=>{socket.write('HTTP/1.1 200 Connection Established\\r\\n\\r\\n');up.write(head);up.pipe(socket);socket.pipe(up)});
  up.on('error',()=>deny(socket));
});
srv.listen(3128,'0.0.0.0');`;
}

function proxyRunning() {
  try {
    const out = execFileSync(DOCKER, ['ps', '--filter', 'name=^de-proxy$', '--format', '{{.Names}}'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    return out === 'de-proxy';
  } catch { return false; }
}

export function ensureProxy() {
  ensureNetwork();
  if (proxyRunning()) return;
  try { execFileSync(DOCKER, ['rm', '-f', 'de-proxy'], { stdio: 'ignore' }); } catch { /* нет контейнера */ }
  execFileSync(DOCKER, ['run', '-d', '--name', 'de-proxy', '--restart', 'unless-stopped', '--user', '0:0', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', IMAGE, 'node', '-e', proxyScript()], { stdio: 'ignore' });
  try { execFileSync(DOCKER, ['network', 'connect', SANDBOX_NET, 'de-proxy'], { stdio: 'ignore' }); } catch { /* уже подключён */ }
}

const PROXY_ENV = [
  '-e', 'HTTP_PROXY=http://de-proxy:3128',
  '-e', 'HTTPS_PROXY=http://de-proxy:3128',
  '-e', 'http_proxy=http://de-proxy:3128',
  '-e', 'https_proxy=http://de-proxy:3128',
  '-e', 'NO_PROXY=',
  '-e', 'npm_config_registry=http://registry.npmjs.org/',
];

// Сборка и установка идут только через прокси с белым списком хостов.
function buildFlags(extra = []) {
  ensureProxy();
  return sandboxFlags(['--network', SANDBOX_NET, ...PROXY_ENV, ...extra]);
}



function ensureNetwork() {
  try { execFileSync(DOCKER, ['network', 'inspect', SANDBOX_NET], { stdio: 'ignore' }); }
  catch { execFileSync(DOCKER, ['network', 'create', '--internal', SANDBOX_NET], { stdio: 'ignore' }); }
}

/* Шлюз — единственный контейнер с доступом к хосту. Само приложение живёт в
   внутренней сети без выхода наружу: оно не может ни в интернет, ни к локальным
   сервисам SAPUN, а браузер студии видит его через шлюз. */
function gatewayScript(appName) {
  return `const http=require('http');
http.createServer((req,res)=>{
  const p=http.request({host:${JSON.stringify(appName)},port:3000,path:req.url,method:req.method,headers:req.headers},(r)=>{
    res.writeHead(r.statusCode||502,r.headers);r.pipe(res);
  });
  req.pipe(p);
  p.on('error',()=>{res.statusCode=502;res.end('preview unavailable');});
}).listen(8080,'0.0.0.0');`;
}

export async function runInSandbox(id, { framework, volume, scripts = {} }) {
  // volume может быть уже готовым именем (de-vol-…) или идентификатором сборки.
  const volName = String(volume || '').startsWith('de-vol-') ? String(volume) : volumeOf(volume || id);
  const port = await freePort(4310);
  const name = containerOf(id);
  const gateway = `${name}-gw`;
  ensureNetwork();
  const cmd = framework === 'next'
    ? 'npx next start -p 3000 -H 0.0.0.0'
    : scripts.start && !/node server\.js/.test(scripts.start)
      ? 'npm run start -- --port 3000'
      : 'npx --yes serve -s dist -l 3000';
  for (const old of [name, gateway]) { try { execFileSync(DOCKER, ['rm', '-f', old], { stdio: 'ignore' }); } catch { /* нет контейнера */ } }
  const started = await docker([
    'run', '-d', '--name', name, ...sandboxFlags(['--network', SANDBOX_NET, '-v', `${volName}:/app`, '-w', '/app', '--memory', '2g', '--cpus', '2']),
    IMAGE, 'sh', '-lc', cmd,
  ], { timeout: 90000 });
  const containerId = started.out.trim().split('\n').pop();
  if (started.code !== 0 || !containerId) throw new Error(`Контейнер не запустился: ${started.out.slice(-300)}`);

  const gw = await docker([
    'run', '-d', '--name', gateway, '--user', '0:0', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '-p', `127.0.0.1:${port}:8080`, IMAGE, 'node', '-e', gatewayScript(name),
  ], { timeout: 60000 });
  const gwId = gw.out.trim().split('\n').pop();
  if (gw.code !== 0 || !gwId) throw new Error(`Шлюз предпросмотра не запустился: ${gw.out.slice(-300)}`);
  try { execFileSync(DOCKER, ['network', 'connect', SANDBOX_NET, gateway], { stdio: 'ignore' }); }
  catch { /* уже подключён */ }

  const url = `http://127.0.0.1:${port}`;
  if (!await waitForUrl(url)) {
    await docker(['rm', '-f', name, gateway], { timeout: 30000 });
    throw new Error('Сервер предпросмотра в песочнице не ответил');
  }
  return { container: containerId.slice(0, 12), containerName: name, gateway, port, url };
}

export async function sandboxExec(id, command) {
  const out = await docker([
    'run', '--rm', ...sandboxFlags(['--network', 'none', '-v', `${volumeOf(id)}:/app`, '-w', '/app']),
    IMAGE, 'sh', '-lc', command,
  ], { timeout: 60000 });
  return { code: out.code, out: out.out.trim() };
}

export function stopSandbox(id) {
  let stopped = false;
  for (const c of [containerOf(id), `${containerOf(id)}-gw`]) {
    try { execFileSync(DOCKER, ['rm', '-f', c], { stdio: 'ignore' }); stopped = true; } catch { /* контейнера нет */ }
  }
  const name = volumeOf(id);
  try { execFileSync(DOCKER, ['volume', 'rm', '-f', name], { stdio: 'ignore' }); stopped = true; } catch { /* volume занят или отсутствует */ }
  return { ok: stopped };
}

export { volumeOf, containerOf };
