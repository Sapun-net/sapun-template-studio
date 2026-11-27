import fsp from 'node:fs/promises';
import path from 'node:path';
import { ensureDir, execFileP, assertInside } from './util.js';

function assertSafeEntries(entries, dest) {
  for (const name of entries) {
    if (!name || name.startsWith('/') || name.includes('..') || /^[a-zA-Z]:[\\/]/.test(name)) {
      throw new Error(`Архив содержит небезопасный путь: ${name}`);
    }
    assertInside(dest, path.join(dest, name));
  }
}

export async function extractArchive(archivePath, dest, log = () => {}) {
  ensureDir(dest);
  const lower = archivePath.toLowerCase();
  if (lower.endsWith('.zip')) {
    const { stdout } = await execFileP('unzip', ['-Z1', archivePath]);
    const entries = stdout.split('\n').map((s) => s.trim()).filter(Boolean);
    if (!entries.length) throw new Error('ZIP-архив пуст или повреждён');
    assertSafeEntries(entries, dest);
    log(`ZIP: ${entries.length} файлов, пути проверены`);
    await execFileP('unzip', ['-q', '-o', archivePath, '-d', dest]);
    return entries;
  }
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
    const { stdout } = await execFileP('tar', ['-tzf', archivePath]);
    const entries = stdout.split('\n').map((s) => s.trim()).filter(Boolean);
    if (!entries.length) throw new Error('TAR-архив пуст или повреждён');
    assertSafeEntries(entries, dest);
    const verbose = await execFileP('tar', ['-tvzf', archivePath]);
    const links = verbose.stdout.split('\n').filter((line) => /^[lh]/.test(line.trim()));
    if (links.length) throw new Error(`TAR-архив содержит ${links.length} символических/жёстких ссылок — распаковка остановлена`);
    log(`TAR: ${entries.length} файлов, пути проверены`);
    await execFileP('tar', ['-xzf', archivePath, '-C', dest]);
    return entries;
  }
  throw new Error(`Неподдерживаемый формат архива: ${path.basename(archivePath)}`);
}

export async function findStaticRoot(dir, maxDepth = 3) {
  const queue = [{ dir, depth: 0 }];
  let best = null;
  while (queue.length) {
    const { dir: cur, depth } = queue.shift();
    let entries = [];
    try { entries = await fsp.readdir(cur, { withFileTypes: true }); } catch { continue; }
    if (entries.some((e) => e.isFile() && /^index\.html?$/i.test(e.name))) {
      const score = depth * -10 + entries.length;
      if (!best || score > best.score) best = { dir: cur, score };
    }
    if (depth >= maxDepth) continue;
    for (const e of entries) {
      if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules') queue.push({ dir: path.join(cur, e.name), depth: depth + 1 });
    }
  }
  return best?.dir || null;
}
