import { getDb } from '../db.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS brands (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  tokens_json TEXT NOT NULL DEFAULT '{}',
  thresholds_json TEXT NOT NULL DEFAULT '{}',
  intent_json TEXT NOT NULL DEFAULT '{}',
  source_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS client_sites (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  base_url TEXT NOT NULL DEFAULT '',
  repo_path TEXT NOT NULL DEFAULT '',
  routes_json TEXT NOT NULL DEFAULT '[]',
  locales_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audits (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  target_url TEXT NOT NULL DEFAULT '',
  ruleset_hash TEXT NOT NULL DEFAULT '',
  matrix_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'running',
  summary_json TEXT NOT NULL DEFAULT '{}',
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  finished_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS findings (
  id TEXT PRIMARY KEY,
  audit_id TEXT NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL,
  class TEXT NOT NULL,
  severity TEXT NOT NULL,
  route TEXT NOT NULL DEFAULT '',
  viewport INTEGER NOT NULL DEFAULT 0,
  locale TEXT NOT NULL DEFAULT '',
  selector TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  measured_json TEXT NOT NULL DEFAULT '{}',
  expected_json TEXT NOT NULL DEFAULT '{}',
  crop_path TEXT NOT NULL DEFAULT '',
  confidence TEXT NOT NULL DEFAULT 'measured',
  blocking INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_findings_audit ON findings(audit_id, class, severity);
CREATE TABLE IF NOT EXISTS baselines (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'production_start',
  route TEXT NOT NULL DEFAULT '/',
  viewport INTEGER NOT NULL DEFAULT 1440,
  locale TEXT NOT NULL DEFAULT 'en',
  media_path TEXT NOT NULL DEFAULT '',
  sha256 TEXT NOT NULL DEFAULT '',
  signature_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_baselines_project ON baselines(project_id, route, viewport, locale);
CREATE TABLE IF NOT EXISTS library_items (
  id TEXT PRIMARY KEY,
  brand_id TEXT NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  slug TEXT NOT NULL,
  dir TEXT NOT NULL DEFAULT '',
  manifest_json TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 1,
  content_hash TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  approved_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(brand_id, kind, slug)
);
CREATE TABLE IF NOT EXISTS brand_hashes (
  brand_id TEXT PRIMARY KEY REFERENCES brands(id) ON DELETE CASCADE,
  files_json TEXT NOT NULL DEFAULT '[]',
  stack_json TEXT NOT NULL DEFAULT '{}',
  recorded_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS library_hashes (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES library_items(id) ON DELETE CASCADE,
  file TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS comparisons (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  before_url TEXT NOT NULL DEFAULT '',
  after_url TEXT NOT NULL DEFAULT '',
  route TEXT NOT NULL DEFAULT '',
  locale TEXT NOT NULL DEFAULT '',
  compare_url TEXT NOT NULL DEFAULT '',
  shots_json TEXT NOT NULL DEFAULT '{}',
  errors_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comparisons_project ON comparisons(project_id, created_at);
CREATE TABLE IF NOT EXISTS composition_plans (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  route TEXT NOT NULL DEFAULT '',
  locale TEXT NOT NULL DEFAULT 'en',
  content_hash TEXT NOT NULL DEFAULT '',
  pattern_chain_json TEXT NOT NULL DEFAULT '[]',
  measurements_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'rendered',
  preview_path TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_composition_project ON composition_plans(project_id, created_at);
`;

let ready = false;

/** Additive migrations only. Never drop or rewrite existing data. */
export function ensureEngineSchema() {
  if (ready) return;
  const db = getDb();
  db.exec(SCHEMA);
  const cols = db.prepare('PRAGMA table_info(projects)').all();
  const names = new Set(cols.map((c) => c.name));
  try {
    if (!names.has('kind')) db.exec("ALTER TABLE projects ADD COLUMN kind TEXT NOT NULL DEFAULT 'template'");
    if (!names.has('brand_id')) db.exec("ALTER TABLE projects ADD COLUMN brand_id TEXT NOT NULL DEFAULT ''");
    if (!names.has('site_url')) db.exec("ALTER TABLE projects ADD COLUMN site_url TEXT NOT NULL DEFAULT ''");
  } catch { /* concurrent start: schema already migrated */ }
  const repoCols = db.prepare('PRAGMA table_info(project_repos)').all().map((c) => c.name);
  try {
    if (!repoCols.includes('base_url')) db.exec("ALTER TABLE project_repos ADD COLUMN base_url TEXT NOT NULL DEFAULT ''");
    if (!repoCols.includes('routes_json')) db.exec("ALTER TABLE project_repos ADD COLUMN routes_json TEXT NOT NULL DEFAULT '[]'");
    if (!repoCols.includes('locales_json')) db.exec("ALTER TABLE project_repos ADD COLUMN locales_json TEXT NOT NULL DEFAULT '[]'");
  } catch { /* already migrated */ }
  const libCols = db.prepare('PRAGMA table_info(library_items)').all().map((c) => c.name);
  try {
    if (!libCols.includes('approval_kind')) db.exec("ALTER TABLE library_items ADD COLUMN approval_kind TEXT NOT NULL DEFAULT ''");
  } catch { /* already migrated */ }
  ready = true;
}

export function engineDb() {
  ensureEngineSchema();
  return getDb();
}

const parse = (raw, fallback) => {
  try { return JSON.parse(raw); } catch { return fallback; }
};

/* ---------------- projects ---------------- */

export function setProjectKind(projectId, kind, brandId = '') {
  engineDb().prepare('UPDATE projects SET kind = ?, brand_id = ? WHERE id = ?').run(kind, brandId, projectId);
  return getProjectKind(projectId);
}

export function getProjectKind(projectId) {
  const row = engineDb().prepare('SELECT kind, brand_id, site_url FROM projects WHERE id = ?').get(projectId);
  return row ? { kind: row.kind, brandId: row.brand_id, siteUrl: row.site_url } : null;
}

/* ---------------- client site ---------------- */

export function getClientSite(projectId) {
  const row = engineDb().prepare('SELECT * FROM client_sites WHERE project_id = ?').get(projectId);
  if (!row) return null;
  return {
    projectId: row.project_id,
    baseUrl: row.base_url,
    repoPath: row.repo_path,
    routes: parse(row.routes_json, []),
    locales: parse(row.locales_json, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function saveClientSite({ projectId, baseUrl, repoPath, routes, locales }) {
  const now = new Date().toISOString();
  const db = engineDb();
  const existing = db.prepare('SELECT project_id, created_at FROM client_sites WHERE project_id = ?').get(projectId);
  db.prepare(`INSERT INTO client_sites (project_id, base_url, repo_path, routes_json, locales_json, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(project_id) DO UPDATE SET base_url=excluded.base_url, repo_path=excluded.repo_path,
      routes_json=excluded.routes_json, locales_json=excluded.locales_json, updated_at=excluded.updated_at`)
    .run(projectId, baseUrl || '', repoPath || '', JSON.stringify(routes || []), JSON.stringify(locales || []), existing?.created_at || now, now);
  db.prepare("UPDATE projects SET kind = 'existing', site_url = ? WHERE id = ?").run(baseUrl || '', projectId);
  return getClientSite(projectId);
}

/* ---------------- brands ---------------- */

export function listBrands() {
  return engineDb().prepare('SELECT * FROM brands ORDER BY name').all().map((row) => ({
    id: row.id, slug: row.slug, name: row.name, status: row.status,
    tokens: parse(row.tokens_json, {}), thresholds: parse(row.thresholds_json, {}),
    intent: parse(row.intent_json, {}), source: parse(row.source_json, {}),
    createdAt: row.created_at, updatedAt: row.updated_at,
  }));
}

export function getBrand(slugOrId) {
  const db = engineDb();
  const row = db.prepare('SELECT * FROM brands WHERE id = ? OR slug = ?').get(slugOrId, slugOrId);
  if (!row) return null;
  return {
    id: row.id, slug: row.slug, name: row.name, status: row.status,
    tokens: parse(row.tokens_json, {}), thresholds: parse(row.thresholds_json, {}),
    intent: parse(row.intent_json, {}), source: parse(row.source_json, {}),
  };
}

export function upsertBrand({ id, slug, name, tokens, thresholds, intent, source }) {
  const now = new Date().toISOString();
  const db = engineDb();
  db.prepare(`INSERT INTO brands (id, slug, name, tokens_json, thresholds_json, intent_json, source_json, status, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,'active',?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, tokens_json=excluded.tokens_json,
      thresholds_json=excluded.thresholds_json, intent_json=excluded.intent_json,
      source_json=excluded.source_json, updated_at=excluded.updated_at`)
    .run(id, slug, name, JSON.stringify(tokens || {}), JSON.stringify(thresholds || {}), JSON.stringify(intent || {}), JSON.stringify(source || {}), now, now);
  return getBrand(id);
}

/* ---------------- library ---------------- */

const mapItem = (row) => ({
  id: row.id, brandId: row.brand_id, kind: row.kind, slug: row.slug, dir: row.dir,
  manifest: parse(row.manifest_json, {}), version: row.version, contentHash: row.content_hash,
  status: row.status, approvalKind: row.approval_kind || '', approvedAt: row.approved_at,
});

export function listLibraryItems(brandId) {
  return engineDb().prepare('SELECT * FROM library_items WHERE brand_id = ? ORDER BY kind, slug').all(brandId).map(mapItem);
}

export function getLibraryItem(id) {
  const row = engineDb().prepare('SELECT * FROM library_items WHERE id = ?').get(id);
  return row ? mapItem(row) : null;
}

export function upsertLibraryItem({ id, brandId, kind, slug, dir, manifest, version = 1, contentHash = '', status = 'draft' }) {
  const now = new Date().toISOString();
  engineDb().prepare(`INSERT INTO library_items (id, brand_id, kind, slug, dir, manifest_json, version, content_hash, status, approved_at, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,'',?,?)
    ON CONFLICT(id) DO UPDATE SET dir=excluded.dir, manifest_json=excluded.manifest_json,
      version=excluded.version, content_hash=excluded.content_hash, status=excluded.status, updated_at=excluded.updated_at`)
    .run(id, brandId, kind, slug, dir || '', JSON.stringify(manifest || {}), version, contentHash, status, now, now);
  return getLibraryItem(id);
}

export function approveLibraryItem(id, hash, kind = 'test') {
  const status = kind === 'owner' ? 'approved' : 'test';
  const now = new Date().toISOString();
  engineDb().prepare("UPDATE library_items SET status = ?, approval_kind = ?, approved_at = ?, content_hash = ?, updated_at = ? WHERE id = ?")
    .run(status, kind, now, hash, now, id);
  return getLibraryItem(id);
}

export function saveLibraryHashes(itemId, hashes) {
  const db = engineDb();
  db.prepare('DELETE FROM library_hashes WHERE item_id = ?').run(itemId);
  const now = new Date().toISOString();
  const stmt = db.prepare('INSERT INTO library_hashes (id, item_id, file, sha256, recorded_at) VALUES (?,?,?,?,?)');
  for (const h of hashes) stmt.run(`${itemId}:${h.file}`, itemId, h.file, h.sha256, now);
}

export function saveBrandHashes(brandId, files, stack) {
  const now = new Date().toISOString();
  engineDb().prepare(`INSERT INTO brand_hashes (brand_id, files_json, stack_json, recorded_at) VALUES (?,?,?,?)
    ON CONFLICT(brand_id) DO UPDATE SET files_json=excluded.files_json, stack_json=excluded.stack_json, recorded_at=excluded.recorded_at`)
    .run(brandId, JSON.stringify(files || []), JSON.stringify(stack || {}), now);
}

export function getBrandHashes(brandId) {
  const row = engineDb().prepare('SELECT * FROM brand_hashes WHERE brand_id = ?').get(brandId);
  if (!row) return null;
  return { files: parse(row.files_json, []), stack: parse(row.stack_json, {}), recordedAt: row.recorded_at };
}

export function getLibraryHashes(itemId) {
  return engineDb().prepare('SELECT file, sha256, recorded_at FROM library_hashes WHERE item_id = ? ORDER BY file').all(itemId)
    .map((r) => ({ file: r.file, sha256: r.sha256, recordedAt: r.recorded_at }));
}

/* ---------------- audits ---------------- */

export function createAudit({ projectId, targetUrl, rulesetHash, matrix }) {
  const now = new Date().toISOString();
  const auditId = `au_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  engineDb().prepare(`INSERT INTO audits (id, project_id, target_url, ruleset_hash, matrix_json, status, created_at)
    VALUES (?,?,?,?,?,'running',?)`).run(auditId, projectId, targetUrl, rulesetHash, JSON.stringify(matrix || {}), now);
  return auditId;
}

export function finishAudit(auditId, { status, summary, error = '' }) {
  engineDb().prepare('UPDATE audits SET status = ?, summary_json = ?, error = ?, finished_at = ? WHERE id = ?')
    .run(status, JSON.stringify(summary || {}), error, new Date().toISOString(), auditId);
}

export function getAudit(auditId) {
  const row = engineDb().prepare('SELECT * FROM audits WHERE id = ?').get(auditId);
  if (!row) return null;
  return {
    id: row.id, projectId: row.project_id, targetUrl: row.target_url, status: row.status,
    matrix: parse(row.matrix_json, {}), summary: parse(row.summary_json, {}), error: row.error,
    createdAt: row.created_at, finishedAt: row.finished_at,
  };
}

export function listAudits(projectId, limit = 10) {
  return engineDb().prepare('SELECT id, status, created_at, finished_at, summary_json FROM audits WHERE project_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(projectId, limit).map((r) => ({ id: r.id, status: r.status, createdAt: r.created_at, finishedAt: r.finished_at, summary: parse(r.summary_json, {}) }));
}

export function saveFindings(auditId, findings) {
  const db = engineDb();
  const now = new Date().toISOString();
  const stmt = db.prepare(`INSERT INTO findings (id, audit_id, rule_id, class, severity, route, viewport, locale, selector,
    reason, measured_json, expected_json, crop_path, confidence, blocking, status, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'open',?)`);
  for (const f of findings) {
    const fid = `f_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    stmt.run(fid, auditId, f.rule, f.class, f.severity, f.route || '', Number(f.viewport) || 0, f.locale || '',
      f.selector || '', f.reason || '', JSON.stringify(f.measured || {}), JSON.stringify(f.expected || {}),
      f.crop || '', f.confidence || 'measured', f.blocking ? 1 : 0, now);
  }
}

export function getFindings(auditId) {
  return engineDb().prepare('SELECT * FROM findings WHERE audit_id = ? ORDER BY class, severity DESC, route, viewport').all(auditId).map((r) => ({
    id: r.id, rule: r.rule_id, class: r.class, severity: r.severity, route: r.route, viewport: r.viewport,
    locale: r.locale, selector: r.selector, reason: r.reason, measured: parse(r.measured_json, {}),
    expected: parse(r.expected_json, {}), crop: r.crop_path, confidence: r.confidence,
    blocking: Boolean(r.blocking), status: r.status, note: r.note,
  }));
}

export function updateFinding(id, { status, note }) {
  engineDb().prepare('UPDATE findings SET status = COALESCE(?, status), note = COALESCE(?, note) WHERE id = ?')
    .run(status || null, note === undefined ? null : note, id);
  const row = engineDb().prepare('SELECT * FROM findings WHERE id = ?').get(id);
  return row ? { id: row.id, status: row.status, note: row.note } : null;
}

/* ---------------- baselines ---------------- */

export function saveBaseline({ projectId, kind, route, viewport, locale, mediaPath, sha256, signature }) {
  const id = `bl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const now = new Date().toISOString();
  engineDb().prepare(`INSERT INTO baselines (id, project_id, kind, route, viewport, locale, media_path, sha256, signature_json, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, projectId, kind, route, viewport, locale, mediaPath, sha256, JSON.stringify(signature || {}), now);
  return { id, kind, route, viewport, locale, mediaPath, sha256 };
}

export function getBaseline(projectId, kind, route, viewport, locale) {
  const row = engineDb().prepare(`SELECT * FROM baselines WHERE project_id = ? AND kind = ? AND route = ? AND viewport = ? AND locale = ?
    ORDER BY created_at DESC LIMIT 1`).get(projectId, kind, route, viewport, locale);
  if (!row) return null;
  return { id: row.id, kind: row.kind, route: row.route, viewport: row.viewport, locale: row.locale, mediaPath: row.media_path, sha256: row.sha256, signature: parse(row.signature_json, {}), createdAt: row.created_at };
}

export function listBaselines(projectId) {
  return engineDb().prepare('SELECT * FROM baselines WHERE project_id = ? ORDER BY created_at DESC').all(projectId)
    .map((r) => ({ id: r.id, kind: r.kind, route: r.route, viewport: r.viewport, locale: r.locale, mediaPath: r.media_path, sha256: r.sha256, createdAt: r.created_at }));
}

/* ---------------- composition ---------------- */

export function saveCompositionPlan({ projectId, route, locale, contentHash, chain, measurements, status, previewPath }) {
  const id = `cp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  engineDb().prepare(`INSERT INTO composition_plans (id, project_id, route, locale, content_hash, pattern_chain_json, measurements_json, status, preview_path, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, projectId, route, locale, contentHash, JSON.stringify(chain || []), JSON.stringify(measurements || {}), status, previewPath || '', new Date().toISOString());
  return id;
}

export function getCompositionPlan(id) {
  const row = engineDb().prepare('SELECT * FROM composition_plans WHERE id = ?').get(id);
  if (!row) return null;
  return { id: row.id, projectId: row.project_id, route: row.route, locale: row.locale, chain: parse(row.pattern_chain_json, []), measurements: parse(row.measurements_json, {}), status: row.status, previewPath: row.preview_path, createdAt: row.created_at };
}

export function listPlans(projectId, limit = 8) {
  return engineDb().prepare('SELECT * FROM composition_plans WHERE project_id = ? ORDER BY created_at DESC LIMIT ?').all(projectId, limit)
    .map((row) => ({
      id: row.id, route: row.route, locale: row.locale, status: row.status,
      chain: parse(row.pattern_chain_json, []), previewPath: row.preview_path, createdAt: row.created_at,
    }));
}

export function saveComparison(c) {
  const db = getDb();
  db.prepare(`INSERT INTO comparisons (id, project_id, before_url, after_url, route, locale, compare_url, shots_json, errors_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    c.id, c.projectId, c.beforeUrl, c.afterUrl, c.route || '', c.locale || '', c.compareUrl,
    JSON.stringify(c.shots || {}), JSON.stringify(c.errors || []), c.createdAt || new Date().toISOString(),
  );
  return getComparison(c.id);
}

export function getComparison(id) {
  const row = getDb().prepare('SELECT * FROM comparisons WHERE id = ?').get(id);
  if (!row) return null;
  return { ...row, shots: JSON.parse(row.shots_json || '{}'), errors: JSON.parse(row.errors_json || '[]') };
}

export function listComparisons(projectId, limit = 5) {
  return getDb().prepare('SELECT * FROM comparisons WHERE project_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(projectId, limit)
    .map((row) => ({ ...row, shots: JSON.parse(row.shots_json || '{}'), errors: JSON.parse(row.errors_json || '[]') }));
}
