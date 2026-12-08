import fs from 'node:fs';
import path from 'node:path';
import { sha256, sha256File } from '../util.js';
import {
  upsertBrand, getBrand, upsertLibraryItem, getLibraryItem, listLibraryItems,
  approveLibraryItem, saveLibraryHashes, getLibraryHashes,
} from './store.js';
import { loadBrand, listPatterns, brandDir } from './layout/render.js';

function listFilesRecursive(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(full));
    else out.push(full);
  }
  return out.sort();
}

export function hashDir(dir) {
  const files = listFilesRecursive(dir);
  const h = sha256(files.map((f) => `${path.basename(f)}:${fs.readFileSync(f)}`).join('\n'));
  return { hash: h, files };
}

/** Read library files into the SQLite index. Files stay the source of truth. */
export function syncBrandLibrary(slug) {
  const { brand, dir } = loadBrand(slug);
  const brandRow = getBrand(slug) || upsertBrand({
    id: `br_${slug}`,
    slug,
    name: brand.name || slug,
    tokens: brand.tokens || {},
    thresholds: brand.thresholds || {},
    intent: brand.intent || {},
    source: brand.source || {},
  });

  const items = [];
  for (const pattern of listPatterns(slug)) {
    const { hash } = hashDir(pattern.dir);
    const existing = listLibraryItems(brandRow.id).find((i) => i.kind === 'section' && i.slug === pattern.slug);
    const status = existing?.status === 'locked' && existing.contentHash === hash ? 'locked' : existing?.status === 'locked' ? 'drift' : 'draft';
    items.push(upsertLibraryItem({
      id: existing?.id || `li_${slug}_section_${pattern.slug}`,
      brandId: brandRow.id,
      kind: 'section',
      slug: pattern.slug,
      dir: pattern.dir,
      manifest: { ...pattern.manifest, _hash: hash, _files: fs.readdirSync(pattern.dir) },
      version: pattern.manifest.version || 1,
      contentHash: hash,
      status: status === 'drift' ? 'drift' : existing?.status === 'locked' ? 'locked' : 'draft',
    }));
  }
  return { brand: brandRow, items, dir };
}

export function approveItem(itemId) {
  const item = getLibraryItem(itemId);
  if (!item) throw new Error('Компонент не найден');
  if (!fs.existsSync(item.dir)) throw new Error('Каталог компонента недоступен');
  const files = listFilesRecursive(item.dir);
  const hashes = files.map((f) => ({ file: path.relative(item.dir, f), sha256: sha256(fs.readFileSync(f)) }));
  const { hash } = hashDir(item.dir);
  saveLibraryHashes(item.id, hashes);
  const approved = approveLibraryItem(item.id, hash);
  writeLockFile(item);
  return approved;
}

/**
 * Portable, Git-reviewable record of what was approved.
 * SQLite is the index; this file is the contract a human can read and diff.
 */
export function writeLockFile(item) {
  const dir = path.dirname(path.dirname(item.dir)); // library/<brand>
  const brandJson = path.join(dir, 'brand.json');
  if (!fs.existsSync(brandJson)) return;
  const brand = JSON.parse(fs.readFileSync(brandJson, 'utf8'));
  const lockPath = path.join(dir, 'library.lock.json');
  const lock = fs.existsSync(lockPath) ? JSON.parse(fs.readFileSync(lockPath, 'utf8')) : { brand: brand.slug, items: {} };
  const files = listFilesRecursive(item.dir);
  lock.brand = brand.slug;
  lock.updatedAt = new Date().toISOString();
  lock.items = lock.items || {};
  lock.items[`${item.kind}/${item.slug}`] = {
    version: item.version,
    hash: item.contentHash,
    approvedAt: new Date().toISOString(),
    files: Object.fromEntries(files.map((f) => [path.relative(item.dir, f), sha256(fs.readFileSync(f))])),
  };
  fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n');
}

/** Recompute hashes and report tampering or drift. */
export function verifyLibrary(slug) {
  const brand = getBrand(slug);
  if (!brand) return { brand: slug, items: [], ok: false, note: 'Бренд не найден в индексе' };
  const rows = listLibraryItems(brand.id);
  const results = rows.map((item) => {
    if (item.status !== 'locked') return { item: item.slug, status: item.status, ok: true, note: 'не утверждён' };
    if (!fs.existsSync(item.dir)) return { item: item.slug, status: 'missing', ok: false, note: 'каталог отсутствует' };
    const recorded = getLibraryHashes(item.id);
    const problems = [];
    for (const rec of recorded) {
      const file = path.join(item.dir, rec.file);
      if (!fs.existsSync(file)) { problems.push({ file: rec.file, problem: 'удалён' }); continue; }
      const actual = sha256(fs.readFileSync(file));
      if (actual !== rec.sha256) problems.push({ file: rec.file, problem: 'изменён', expected: rec.sha256.slice(0, 12), actual: actual.slice(0, 12) });
    }
    const known = new Set(recorded.map((r) => r.file));
    for (const f of listFilesRecursive(item.dir)) {
      const rel = path.relative(item.dir, f);
      if (!known.has(rel)) problems.push({ file: rel, problem: 'добавлен после утверждения' });
    }
    return { item: item.slug, status: item.status, ok: problems.length === 0, problems };
  });
  return { brand: brand.slug, ok: results.every((r) => r.ok), items: results, checkedAt: new Date().toISOString() };
}
