import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { DOWNLOAD_DIR, MEDIA_DIR, downloadFile, ensureDir, sha256File, slugify } from './util.js';
import { extractArchive, findStaticRoot } from './archive.js';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.svg': 'image/svg+xml',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.mp4': 'video/mp4', '.pdf': 'application/pdf',
};

export function serveDir(dir) {
  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://127.0.0.1');
      let p = decodeURIComponent(u.pathname);
      if (p.endsWith('/')) p += 'index.html';
      const file = path.resolve(dir, `.${p}`);
      const rel = path.relative(path.resolve(dir), file);
      if (rel.startsWith('..') || path.isAbsolute(rel)) { res.writeHead(403); res.end('forbidden'); return; }
      const st = await fsp.stat(file).catch(() => null);
      if (!st || !st.isFile()) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, {
        'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      createReadStream(file).pipe(res);
    } catch {
      res.writeHead(500); res.end('error');
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, port, url: `http://127.0.0.1:${port}` });
    });
  });
}

export async function prepareStaticPreview(candidate, { log = () => {} } = {}) {
  if (!candidate.download_url) return { ok: false, error: 'Нет ссылки на скачивание исходников' };
  const key = slugify(`${candidate.source}-${candidate.source_key}`, 'template');
  const base = path.join(MEDIA_DIR, 'previews', key);
  ensureDir(base);
  const archiveExt = /\.zip($|\?)/i.test(candidate.download_url) ? '.zip' : '.tar.gz';
  const archivePath = path.join(DOWNLOAD_DIR, `${key}${archiveExt}`);
  log(`Локальная сборка: скачиваю ${candidate.download_url}`);
  const dl = await downloadFile(candidate.download_url, archivePath);
  log(`Архив: ${(dl.bytes / 1024 / 1024).toFixed(1)} MB, sha256 ${dl.sha256.slice(0, 16)}…`);
  const dest = path.join(base, 'src');
  await fsp.rm(dest, { recursive: true, force: true });
  const entries = await extractArchive(archivePath, dest, log);
  const root = await findStaticRoot(dest);
  if (!root) return { ok: false, error: 'В архиве не найден index.html — статическая сборка невозможна', archivePath, sha256: dl.sha256 };
  const indexHtml = await fsp.readFile(path.join(root, 'index.html'), 'utf8').catch(() => '');
  const hasPackageJson = await fsp.access(path.join(root, 'package.json')).then(() => true).catch(() => false);
  if (hasPackageJson && /<script[^>]+type=["']module["'][^>]+src=["']\/?src\//i.test(indexHtml)) {
    return { ok: false, error: 'Это исходник фреймворка (Vite/React), требуется npm-сборка. Безопасная автоматическая сборка в v1 не выполняется.', archivePath, sha256: dl.sha256 };
  }
  const served = await serveDir(root);
  log(`Локальный предпросмотр: ${served.url}/ (изолированная статическая раздача)`);
  return {
    ok: true,
    dir: root,
    archivePath,
    sha256: dl.sha256,
    entries: entries.length,
    url: `${served.url}/`,
    close: () => new Promise((r) => served.server.close(r)),
  };
}
