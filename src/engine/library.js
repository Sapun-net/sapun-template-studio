import fs from 'node:fs';
import path from 'node:path';
import { ROOT, sha256 } from '../util.js';
import {
  upsertBrand, getBrand, upsertLibraryItem, getLibraryItem, listLibraryItems,
  approveLibraryItem, saveLibraryHashes, getLibraryHashes,
  saveBrandHashes, getBrandHashes,
} from './store.js';
import { loadBrand, listPatterns } from './layout/render.js';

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

/** Versions of the rendering stack that can change the visual result. */
export function renderStack() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const deps = pkg.dependencies || {};
  return {
    playwright: deps['playwright-core'] || '',
    axe: deps['axe-core'] || '',
    pngjs: deps.pngjs || '',
    browser: 'chrome (system, channel=chrome)',
  };
}

/** Files that define the shared visual language of a brand. */
export function sharedFiles(slug) {
  const { dir } = loadBrand(slug);
  const files = [path.join(dir, 'brand.json'), path.join(dir, 'base.css')];
  for (const pattern of listPatterns(slug)) files.push(path.join(pattern.dir, 'section.css'));
  return files.filter((f) => fs.existsSync(f)).map((f) => ({ file: path.relative(dir, f), sha256: sha256(fs.readFileSync(f)) }));
}

/**
 * Shared tokens, base styles and section styles are approved together with the
 * first component. A later change is a hard error until the owner re-approves.
 */
export function ensureBrandShareLocked(slug, { relock = false } = {}) {
  const brand = getBrand(slug);
  if (!brand) throw new Error('Бренд не найден в индексе');
  const current = sharedFiles(slug);
  const stack = renderStack();
  const recorded = getBrandHashes(brand.id);

  if (recorded && !relock) {
    const problems = [];
    const known = new Map(recorded.files.map((f) => [f.file, f.sha256]));
    for (const f of current) {
      if (!known.has(f.file)) problems.push(`${f.file} — добавлен после утверждения`);
      else if (known.get(f.file) !== f.sha256) problems.push(`${f.file} — изменён после утверждения`);
    }
    for (const f of recorded.files) if (!current.some((c) => c.file === f.file)) problems.push(`${f.file} — удалён`);
    if (problems.length) {
      throw new Error(`Общие токены и базовые стили изменились после утверждения: ${problems.join('; ')}. Нужно отдельное утверждение владельца.`);
    }
    return { locked: true, files: recorded.files, stack: recorded.stack, recordedAt: recorded.recordedAt, relocked: false };
  }

  saveBrandHashes(brand.id, current, stack);
  return { locked: true, files: current, stack, recordedAt: new Date().toISOString(), relocked: Boolean(recorded) };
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
    const approvedStatus = existing?.status === 'approved' || existing?.status === 'test' || existing?.status === 'locked';
    const status = approvedStatus ? (existing.contentHash === hash ? (existing.status === 'locked' ? 'approved' : existing.status) : 'drift') : 'draft';
    items.push(upsertLibraryItem({
      id: existing?.id || `li_${slug}_section_${pattern.slug}`,
      brandId: brandRow.id,
      kind: 'section',
      slug: pattern.slug,
      dir: pattern.dir,
      manifest: { ...pattern.manifest, _hash: hash, _files: fs.readdirSync(pattern.dir) },
      version: pattern.manifest.version || 1,
      contentHash: hash,
      status,
    }));
  }
  return { brand: brandRow, items, dir };
}

export function approveItem(itemId, { kind = 'test' } = {}) {
  const item = getLibraryItem(itemId);
  if (!item) throw new Error('Компонент не найден');
  if (!fs.existsSync(item.dir)) throw new Error('Каталог компонента недоступен');
  const brand = getBrand(item.brandId);
  // Shared tokens are only locked by an owner approval; a test approval must not
  // make the brand look approved.
  if (kind === 'owner' || getBrandHashes(brand.id)) ensureBrandShareLocked(brand.slug);
  const files = listFilesRecursive(item.dir);
  const hashes = files.map((f) => ({ file: path.relative(item.dir, f), sha256: sha256(fs.readFileSync(f)) }));
  const { hash } = hashDir(item.dir);
  saveLibraryHashes(item.id, hashes);
  const approved = approveLibraryItem(item.id, hash, kind);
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
    kind: item.approvalKind || 'test',
    approvedAt: new Date().toISOString(),
    files: Object.fromEntries(files.map((f) => [path.relative(item.dir, f), sha256(fs.readFileSync(f))])),
  };
  const brandRow = getBrand(brand.slug);
  const shared = brandRow ? getBrandHashes(brandRow.id) : null;
  if (shared) {
    lock.shared = {
      files: Object.fromEntries(shared.files.map((f) => [f.file, f.sha256])),
      stack: shared.stack,
      recordedAt: shared.recordedAt,
    };
  }
  fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n');
}

/** Recompute hashes and report tampering or drift, including shared tokens. */
export function verifyLibrary(slug) {
  const brand = getBrand(slug);
  if (!brand) return { brand: slug, items: [], ok: false, note: 'Бренд не найден в индексе', shared: { ok: false, problems: [] } };

  const sharedRecorded = getBrandHashes(brand.id);
  let shared = { ok: false, note: 'общие токены и стили ещё не утверждались', problems: [] };
  if (sharedRecorded) {
    const current = sharedFiles(slug);
    const problems = [];
    const known = new Map(sharedRecorded.files.map((f) => [f.file, f.sha256]));
    for (const f of current) {
      if (!known.has(f.file)) problems.push({ file: f.file, problem: 'добавлен после утверждения' });
      else if (known.get(f.file) !== f.sha256) problems.push({ file: f.file, problem: 'изменён', expected: known.get(f.file).slice(0, 12), actual: f.sha256.slice(0, 12) });
    }
    for (const f of sharedRecorded.files) if (!current.some((c) => c.file === f.file)) problems.push({ file: f.file, problem: 'удалён' });
    const stackNow = renderStack();
    const stackDrift = Object.keys(stackNow)
      .filter((k) => sharedRecorded.stack?.[k] !== stackNow[k])
      .map((k) => ({ key: k, expected: sharedRecorded.stack?.[k], actual: stackNow[k] }));
    shared = { ok: problems.length === 0, problems, stackDrift, stack: sharedRecorded.stack, recordedAt: sharedRecorded.recordedAt };
  }

  const rows = listLibraryItems(brand.id);
  const results = rows.map((item) => {
    if (!['approved', 'test', 'locked'].includes(item.status)) return { item: item.slug, status: item.status, ok: true, note: 'не утверждён' };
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
    return { item: item.slug, status: item.status, kind: item.approvalKind || '', ok: problems.length === 0, problems };
  });

  return {
    brand: brand.slug,
    ok: shared.ok && results.every((r) => r.ok),
    shared,
    items: results,
    checkedAt: new Date().toISOString(),
  };
}

/** Approved components only: locked, hash-verified, shared contract intact. */
export function approvedPatternSlugs(slug) {
  const verification = verifyLibrary(slug);
  if (!verification.shared.ok) {
    return { ok: false, reason: 'Общие токены и базовые стили не утверждены или изменены', slugs: [], verification };
  }
  const brand = getBrand(slug);
  const all = listLibraryItems(brand.id);
  const owned = all.filter((i) => i.status === 'approved');
  const testOnly = all.filter((i) => i.status === 'test').map((i) => i.slug);
  const slugs = owned.filter((i) => verification.items.find((v) => v.item === i.slug)?.ok).map((i) => i.slug);
  const reason = slugs.length
    ? ''
    : testOnly.length
      ? `Есть только тестовые утверждения (${testOnly.join(', ')}) — для утверждённой сборки нужно утверждение владельца`
      : 'Нет утверждённых компонентов';
  return { ok: slugs.length > 0, reason, slugs, testOnly, verification };
}
