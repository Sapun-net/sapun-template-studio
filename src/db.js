import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { DATA_DIR, ensureDir, id, nowIso } from './util.js';
import { describeCandidatePreview } from './preview.js';
import { exportTaskAttachmentsSync } from './attachments.js';

let db;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  client TEXT DEFAULT '',
  brief_text TEXT NOT NULL,
  brief_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS candidates (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  source_key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  repo_url TEXT DEFAULT '',
  demo_url TEXT DEFAULT '',
  download_url TEXT DEFAULT '',
  license TEXT DEFAULT '',
  license_url TEXT DEFAULT '',
  license_class TEXT DEFAULT 'unknown',
  stack TEXT DEFAULT '',
  pages_json TEXT NOT NULL DEFAULT '[]',
  missing_json TEXT NOT NULL DEFAULT '[]',
  detected_json TEXT NOT NULL DEFAULT '[]',
  score REAL DEFAULT 0,
  stars INTEGER DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DISCOVERED',
  pinned_commit TEXT DEFAULT '',
  version_pin TEXT DEFAULT '',
  raw_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE(project_id, source, source_key)
);
CREATE TABLE IF NOT EXISTS screenshots (
  id TEXT PRIMARY KEY,
  candidate_id TEXT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  page TEXT NOT NULL,
  width INTEGER NOT NULL,
  path TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT DEFAULT '',
  captured_at TEXT NOT NULL,
  UNIQUE(candidate_id, page, width)
);
CREATE TABLE IF NOT EXISTS selections (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  candidate_id TEXT NOT NULL REFERENCES candidates(id),
  pinned_commit TEXT DEFAULT '',
  version_pin TEXT DEFAULT '',
  license TEXT DEFAULT '',
  license_url TEXT DEFAULT '',
  screenshot_manifest_json TEXT NOT NULL DEFAULT '[]',
  allowed_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT DEFAULT '',
  approved_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS locks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  selection_id TEXT NOT NULL REFERENCES selections(id),
  content_md TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS builds (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  selection_id TEXT NOT NULL REFERENCES selections(id),
  workspace_path TEXT NOT NULL,
  status TEXT NOT NULL,
  handoff_md TEXT DEFAULT '',
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  build_id TEXT NOT NULL REFERENCES builds(id),
  status TEXT NOT NULL,
  report_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS search_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  sources_json TEXT NOT NULL DEFAULT '{}',
  log_json TEXT NOT NULL DEFAULT '[]',
  started_at TEXT NOT NULL,
  finished_at TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS runtimes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  build_id TEXT NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
  stack TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'READY',
  pid INTEGER NOT NULL DEFAULT 0,
  port INTEGER NOT NULL DEFAULT 0,
  url TEXT NOT NULL DEFAULT '',
  authorized_at TEXT NOT NULL DEFAULT '',
  install_hash TEXT NOT NULL DEFAULT '',
  installed_at TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL DEFAULT '',
  stopped_at TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  log_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL,
  UNIQUE(build_id)
);
CREATE TABLE IF NOT EXISTS project_repos (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  repo_path TEXT NOT NULL,
  remote_url TEXT NOT NULL DEFAULT '',
  branch TEXT NOT NULL DEFAULT 'main',
  head_sha TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'linked',
  memory_initialized_at TEXT NOT NULL DEFAULT '',
  last_checked_at TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_permissions (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  allow_production INTEGER NOT NULL DEFAULT 0,
  allow_deploy INTEGER NOT NULL DEFAULT 0,
  allow_other_repos INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'improvement',
  priority TEXT NOT NULL DEFAULT 'normal',
  status TEXT NOT NULL DEFAULT 'NEW',
  attachment_json TEXT NOT NULL DEFAULT '[]',
  plan_md TEXT NOT NULL DEFAULT '',
  result_md TEXT NOT NULL DEFAULT '',
  branch TEXT NOT NULL DEFAULT '',
  changed_files_json TEXT NOT NULL DEFAULT '[]',
  agent_run_id TEXT NOT NULL DEFAULT '',
  released_sha TEXT NOT NULL DEFAULT '',
  accepted_at TEXT NOT NULL DEFAULT '',
  applied_sha TEXT NOT NULL DEFAULT '',
  source_head TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL DEFAULT '',
  runner TEXT NOT NULL DEFAULT 'hermes',
  requested_model TEXT NOT NULL DEFAULT '',
  requested_effort TEXT NOT NULL DEFAULT '',
  effective_model TEXT NOT NULL DEFAULT '',
  effective_effort TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'QUEUED',
  phase TEXT NOT NULL DEFAULT '',
  pid INTEGER NOT NULL DEFAULT 0,
  log_json TEXT NOT NULL DEFAULT '[]',
  result_md TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  branch TEXT NOT NULL DEFAULT '',
  worktree TEXT NOT NULL DEFAULT '',
  changed_files_json TEXT NOT NULL DEFAULT '[]',
  commit_sha TEXT NOT NULL DEFAULT '',
  base_sha TEXT NOT NULL DEFAULT '',
  accepted_at TEXT NOT NULL DEFAULT '',
  applied_sha TEXT NOT NULL DEFAULT '',
  source_head TEXT NOT NULL DEFAULT '',
  context_sha256 TEXT NOT NULL DEFAULT '',
  usage_json TEXT NOT NULL DEFAULT '{}',
  progress_json TEXT NOT NULL DEFAULT '{}',
  started_at TEXT NOT NULL DEFAULT '',
  finished_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_attempts (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  worktree_key TEXT NOT NULL DEFAULT '',
  phase TEXT NOT NULL,
  activity TEXT NOT NULL,
  started_at TEXT NOT NULL,
  worker_seen_at TEXT NOT NULL,
  agent_seen_at TEXT NOT NULL DEFAULT '',
  stop_requested_at TEXT NOT NULL DEFAULT '',
  finished_at TEXT NOT NULL DEFAULT '',
  ownership_released INTEGER NOT NULL DEFAULT 0,
  outcome TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  metrics_json TEXT NOT NULL DEFAULT '{}'
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_attempt_task_owner
  ON agent_attempts(task_id) WHERE ownership_released = 0;
CREATE UNIQUE INDEX IF NOT EXISTS agent_attempt_worktree_owner
  ON agent_attempts(worktree_key) WHERE ownership_released = 0 AND worktree_key != '';
CREATE INDEX IF NOT EXISTS agent_attempt_run_history ON agent_attempts(run_id, started_at);
CREATE TABLE IF NOT EXISTS agent_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id TEXT NOT NULL REFERENCES agent_attempts(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  message TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_event_attempt_order ON agent_events(attempt_id, seq);

CREATE TABLE IF NOT EXISTS protected_proposals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL DEFAULT '',
  run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  kind TEXT NOT NULL,
  base_sha256 TEXT NOT NULL DEFAULT '',
  proposed_sha256 TEXT NOT NULL DEFAULT '',
  patch TEXT NOT NULL,
  patch_sha256 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  decision_note TEXT NOT NULL DEFAULT '',
  applied_commit TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  decided_at TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS protected_proposal_exact ON protected_proposals(run_id, path, patch_sha256);
CREATE INDEX IF NOT EXISTS protected_proposal_run ON protected_proposals(run_id, created_at);
CREATE TABLE IF NOT EXISTS protected_decisions (
  id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL REFERENCES protected_proposals(id) ON DELETE CASCADE,
  decision TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  patch_sha256 TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_capabilities (
  runner TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL DEFAULT '{}',
  fetched_at TEXT NOT NULL,
  error TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS project_releases (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  environment TEXT NOT NULL DEFAULT 'preview',
  sha TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  pr_url TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  checks_json TEXT NOT NULL DEFAULT '[]',
  evidence_json TEXT NOT NULL DEFAULT '[]',
  rollback TEXT NOT NULL DEFAULT '',
  released_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_candidates_project ON candidates(project_id);
CREATE INDEX IF NOT EXISTS idx_screenshots_candidate ON screenshots(candidate_id);
CREATE INDEX IF NOT EXISTS idx_runtimes_project ON runtimes(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON project_tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_agent_runs_project ON agent_runs(project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_releases_project ON project_releases(project_id, created_at);
`;

export function getDb() {
  if (!db) {
    ensureDir(DATA_DIR);
    db = new DatabaseSync(path.join(DATA_DIR, 'studio.db'));
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec(SCHEMA);
    for (const sql of [
      "ALTER TABLE project_tasks ADD COLUMN accepted_at TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE project_tasks ADD COLUMN applied_sha TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE project_tasks ADD COLUMN source_head TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE agent_runs ADD COLUMN accepted_at TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE agent_runs ADD COLUMN applied_sha TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE agent_runs ADD COLUMN source_head TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE agent_runs ADD COLUMN base_sha TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE agent_runs ADD COLUMN progress_json TEXT NOT NULL DEFAULT '{}'",
    ]) {
      try { db.exec(sql); } catch (err) {
        if (!/duplicate column name/i.test(String(err.message))) throw err;
      }
    }
  }
  return db;
}

export function closeDb() {
  if (db) {
    db.close();
    db = null;
  }
}

export function plain(row) {
  return row ? { ...row } : row;
}

function parseJson(value, fallback) {
  try { return JSON.parse(value); } catch { return fallback; }
}

export function hydrateCandidate(row) {
  if (!row) return null;
  const c = plain(row);
  c.pages = parseJson(c.pages_json, []);
  c.missing = parseJson(c.missing_json, []);
  c.detected = parseJson(c.detected_json, []);
  c.raw = parseJson(c.raw_json, {});
  delete c.pages_json;
  delete c.missing_json;
  delete c.detected_json;
  delete c.raw_json;
  return c;
}

export function createProject({ name, client = '', briefText, brief }) {
  const d = getDb();
  const pid = id('prj');
  const ts = nowIso();
  d.prepare(`INSERT INTO projects (id,name,client,brief_text,brief_json,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`)
    .run(pid, name, client, briefText, JSON.stringify(brief), 'draft', ts, ts);
  return getProject(pid);
}

export function listProjects() {
  const d = getDb();
  const rows = d.prepare(`
    SELECT p.*, (SELECT COUNT(*) FROM candidates c WHERE c.project_id = p.id) AS candidate_count,
           (SELECT COUNT(*) FROM selections s WHERE s.project_id = p.id) AS selection_count
    FROM projects p ORDER BY p.updated_at DESC`).all();
  return rows.map((r) => ({ ...plain(r), brief: parseJson(r.brief_json, {}) }));
}

export function getProject(pid) {
  const d = getDb();
  const row = d.prepare('SELECT * FROM projects WHERE id = ?').get(pid);
  if (!row) return null;
  const p = { ...plain(row), brief: parseJson(row.brief_json, {}) };
  p.candidates = getCandidates(pid);
  p.selection = getSelection(pid);
  p.lock = getLock(pid);
  p.builds = getBuilds(pid);
  p.reviews = getReviews(pid);
  p.repo = getProjectRepo(pid);
  p.permissions = getProjectPermissions(pid);
  p.tasks = getProjectTasks(pid);
  p.agentRuns = getAgentRuns(pid);
  p.releases = getReleases(pid);
  p.runs = d.prepare('SELECT * FROM search_runs WHERE project_id = ? ORDER BY started_at DESC LIMIT 10').all().map((r) => ({
    ...plain(r),
    sources: parseJson(r.sources_json, {}),
    log: parseJson(r.log_json, []),
  }));
  return p;
}

export function updateProject(pid, fields) {
  const d = getDb();
  const sets = [];
  const vals = [];
  if (fields.name !== undefined) { sets.push('name = ?'); vals.push(fields.name); }
  if (fields.client !== undefined) { sets.push('client = ?'); vals.push(fields.client); }
  if (fields.brief_text !== undefined) { sets.push('brief_text = ?'); vals.push(fields.brief_text); }
  if (fields.brief !== undefined) { sets.push('brief_json = ?'); vals.push(JSON.stringify(fields.brief)); }
  if (fields.status !== undefined) { sets.push('status = ?'); vals.push(fields.status); }
  sets.push('updated_at = ?'); vals.push(nowIso());
  vals.push(pid);
  d.prepare(`UPDATE projects SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  return getProject(pid);
}

export function touchProject(pid) {
  getDb().prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(nowIso(), pid);
}

const RANK = {
  DISCOVERED: 0, CODE_LICENSE_VERIFIED: 1, VISUAL_VERIFIED: 2, OWNER_APPROVED: 3, IMPLEMENTED: 4, RELEASED: 5,
  BLOCKED: 0, REJECTED: 0,
};

export function upsertCandidates(projectId, candidates) {
  const d = getDb();
  const existing = new Map(d.prepare('SELECT id, source, source_key, status, pinned_commit, version_pin FROM candidates WHERE project_id = ?').all(projectId)
    .map((r) => [`${r.source}::${r.source_key}`, plain(r)]));
  const insert = d.prepare(`INSERT INTO candidates
    (id,project_id,source,source_key,name,description,repo_url,demo_url,download_url,license,license_url,license_class,stack,pages_json,missing_json,detected_json,score,stars,status,pinned_commit,version_pin,raw_json,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const update = d.prepare(`UPDATE candidates SET
    name=?, description=?, repo_url=?, demo_url=?, download_url=?, license=?, license_url=?, license_class=?,
    stack=?, pages_json=?, missing_json=?, detected_json=?, score=?, stars=?, raw_json=?, pinned_commit=?
    WHERE id=?`);
  let added = 0;
  let refreshed = 0;
  for (const c of candidates) {
    const key = `${c.source}::${c.source_key}`;
    const prev = existing.get(key);
    if (prev) {
      const status = (RANK[c.status] ?? 0) > (RANK[prev.status] ?? 0) ? c.status : prev.status;
      update.run(c.name, c.description || '', c.repo_url || '', c.demo_url || '', c.download_url || '', c.license || '', c.license_url || '',
        c.license_class || 'unknown', c.stack || '', JSON.stringify(c.pages || []), JSON.stringify(c.missing || []), JSON.stringify(c.detected || []),
        Number(c.score) || 0, Number(c.stars) || 0, JSON.stringify(c.raw || {}), c.pinned_commit || prev.pinned_commit || '', prev.id);
      d.prepare('UPDATE candidates SET status = ? WHERE id = ?').run(status, prev.id);
      refreshed += 1;
    } else {
      insert.run(
        id('cnd'), projectId, c.source, c.source_key, c.name, c.description || '', c.repo_url || '', c.demo_url || '', c.download_url || '',
        c.license || '', c.license_url || '', c.license_class || 'unknown', c.stack || '', JSON.stringify(c.pages || []),
        JSON.stringify(c.missing || []), JSON.stringify(c.detected || []), Number(c.score) || 0, Number(c.stars) || 0,
        c.status || 'CODE_LICENSE_VERIFIED', c.pinned_commit || '', c.version_pin || '', JSON.stringify(c.raw || {}), nowIso(),
      );
      added += 1;
    }
  }
  touchProject(projectId);
  return { added, refreshed, total: getCandidates(projectId).length };
}

export function pruneCandidates(projectId, keepKeys) {
  const d = getDb();
  const keep = new Set(keepKeys);
  const rows = d.prepare('SELECT id, source, source_key, status FROM candidates WHERE project_id = ?').all(projectId);
  let removed = 0;
  for (const r of rows) {
    if (['OWNER_APPROVED', 'IMPLEMENTED', 'RELEASED'].includes(r.status)) continue;
    if (!keep.has(`${r.source}::${r.source_key}`)) {
      d.prepare('DELETE FROM candidates WHERE id = ?').run(r.id);
      removed += 1;
    }
  }
  return removed;
}

export function getCandidates(projectId) {
  const d = getDb();
  const rows = d.prepare('SELECT * FROM candidates WHERE project_id = ? ORDER BY score DESC, stars DESC, name ASC').all(projectId);
  return rows.map((r) => {
    const c = hydrateCandidate(r);
    c.screenshots = getScreenshots(c.id);
    c.preview = describeCandidatePreview(c);
    return c;
  });
}

export function getCandidate(cid) {
  const row = getDb().prepare('SELECT * FROM candidates WHERE id = ?').get(cid);
  if (!row) return null;
  const c = hydrateCandidate(row);
  c.screenshots = getScreenshots(c.id);
  c.preview = describeCandidatePreview(c);
  return c;
}

export function updateCandidate(cid, fields) {
  const d = getDb();
  const allowed = ['status', 'pinned_commit', 'version_pin', 'demo_url', 'score', 'missing_json', 'pages_json', 'detected_json', 'raw_json'];
  const sets = [];
  const vals = [];
  for (const [k, v] of Object.entries(fields)) {
    if (!allowed.includes(k)) continue;
    sets.push(`${k} = ?`);
    vals.push(v);
  }
  if (!sets.length) return getCandidate(cid);
  vals.push(cid);
  d.prepare(`UPDATE candidates SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  return getCandidate(cid);
}

export function setCandidateStatus(cid, status) {
  return updateCandidate(cid, { status });
}

export function setCandidatePreview(cid, url, targets = null) {
  const c = getCandidate(cid);
  if (!c) return null;
  const raw = { ...(c.raw || {}), local_preview_url: url || '', local_preview_set_at: nowIso(), local_preview_checked_at: nowIso() };
  if (targets && typeof targets === 'object') raw.target_pages = targets;
  return updateCandidate(cid, { raw_json: JSON.stringify(raw) });
}

export function saveScreenshots(candidateId, shots) {
  const d = getDb();
  const stmt = d.prepare(`INSERT INTO screenshots (id,candidate_id,page,width,path,status,error,captured_at)
    VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(candidate_id,page,width) DO UPDATE SET path=excluded.path,status=excluded.status,error=excluded.error,captured_at=excluded.captured_at`);
  for (const s of shots) {
    stmt.run(id('shot'), candidateId, s.page, Number(s.width), s.path || '', s.status, s.error || '', nowIso());
  }
  return getScreenshots(candidateId);
}

export function getScreenshots(candidateId) {
  return getDb().prepare('SELECT * FROM screenshots WHERE candidate_id = ? ORDER BY page, width DESC').all(candidateId).map(plain);
}

export function saveSelection({ projectId, candidateId, pinnedCommit, versionPin, license, licenseUrl, screenshotManifest, allowed, notes }) {
  const d = getDb();
  // Keep earlier approvals: a build may reference the previous selection via
  // builds.selection_id. The latest row is the active owner decision, while
  // the old selection and TEMPLATE-LOCK remain auditable.
  const sid = id('sel');
  d.prepare(`INSERT INTO selections (id,project_id,candidate_id,pinned_commit,version_pin,license,license_url,screenshot_manifest_json,allowed_json,notes,approved_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(sid, projectId, candidateId, pinnedCommit || '', versionPin || '', license || '', licenseUrl || '',
      JSON.stringify(screenshotManifest || []), JSON.stringify(allowed || []), notes || '', nowIso());
  updateCandidate(candidateId, { status: 'OWNER_APPROVED', pinned_commit: pinnedCommit || '', version_pin: versionPin || '' });
  getDb().prepare(`UPDATE projects SET status = 'approved', updated_at = ? WHERE id = ?`).run(nowIso(), projectId);
  return getSelection(projectId);
}

export function getSelection(projectId) {
  const row = getDb().prepare('SELECT * FROM selections WHERE project_id = ? ORDER BY approved_at DESC LIMIT 1').get(projectId);
  if (!row) return null;
  const s = plain(row);
  s.screenshot_manifest = parseJson(s.screenshot_manifest_json, []);
  s.allowed = parseJson(s.allowed_json, []);
  delete s.screenshot_manifest_json;
  delete s.allowed_json;
  s.candidate = getCandidate(s.candidate_id);
  return s;
}

export function saveLock({ projectId, selectionId, contentMd }) {
  const d = getDb();
  const lockId = id('lck');
  d.prepare('INSERT INTO locks (id,project_id,selection_id,content_md,created_at) VALUES (?,?,?,?,?)')
    .run(lockId, projectId, selectionId, contentMd, nowIso());
  d.prepare(`UPDATE projects SET status = 'locked', updated_at = ? WHERE id = ?`).run(nowIso(), projectId);
  return getLock(projectId);
}

export function getLock(projectId) {
  const row = getDb().prepare('SELECT * FROM locks WHERE project_id = ? ORDER BY created_at DESC LIMIT 1').get(projectId);
  return plain(row);
}

export function saveBuild({ projectId, selectionId, workspacePath, status, handoffMd, meta }) {
  const buildId = meta?.build_id || id('bld');
  const d = getDb();
  d.prepare('INSERT INTO builds (id,project_id,selection_id,workspace_path,status,handoff_md,meta_json,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(buildId, projectId, selectionId, workspacePath, status, handoffMd || '', JSON.stringify({ ...(meta || {}), build_id: buildId }), nowIso());
  d.prepare(`UPDATE projects SET status = ?, updated_at = ? WHERE id = ?`).run(status === 'READY' ? 'built' : 'build_failed', nowIso(), projectId);
  return getBuild(buildId);
}

export function getBuild(buildId) {
  const row = getDb().prepare('SELECT * FROM builds WHERE id = ?').get(buildId);
  if (!row) return null;
  return { ...plain(row), meta: parseJson(row.meta_json, {}) };
}

export function getBuilds(projectId) {
  return getDb().prepare('SELECT * FROM builds WHERE project_id = ? ORDER BY created_at DESC').all(projectId)
    .map((r) => ({ ...plain(r), meta: parseJson(r.meta_json, {}) }));
}

export function hydrateRuntime(row) {
  if (!row) return null;
  const runtime = plain(row);
  runtime.logs = parseJson(runtime.log_json, []);
  delete runtime.log_json;
  return runtime;
}

export function getRuntime(buildId) {
  const row = getDb().prepare('SELECT * FROM runtimes WHERE build_id = ?').get(buildId);
  return hydrateRuntime(row);
}

export function getRuntimeForProject(projectId, buildId = '') {
  const d = getDb();
  const row = buildId
    ? d.prepare('SELECT * FROM runtimes WHERE project_id = ? AND build_id = ?').get(projectId, buildId)
    : d.prepare('SELECT * FROM runtimes WHERE project_id = ? ORDER BY updated_at DESC LIMIT 1').get(projectId);
  return hydrateRuntime(row);
}

export function listRuntimes() {
  return getDb().prepare('SELECT * FROM runtimes ORDER BY updated_at DESC').all().map(hydrateRuntime);
}

export function saveRuntime({ projectId, buildId, stack = '', status = 'READY', pid = 0, port = 0, url = '', authorizedAt = '', installHash = '', installedAt = '', startedAt = '', stoppedAt = '', error = '', logs = [] }) {
  const d = getDb();
  const existing = d.prepare('SELECT id, authorized_at FROM runtimes WHERE build_id = ?').get(buildId);
  const rid = existing?.id || id('run');
  const auth = authorizedAt || existing?.authorized_at || '';
  d.prepare(`INSERT INTO runtimes
    (id,project_id,build_id,stack,status,pid,port,url,authorized_at,install_hash,installed_at,started_at,stopped_at,error,log_json,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(build_id) DO UPDATE SET
      project_id=excluded.project_id, stack=excluded.stack, status=excluded.status, pid=excluded.pid,
      port=excluded.port, url=excluded.url, authorized_at=excluded.authorized_at, install_hash=excluded.install_hash,
      installed_at=excluded.installed_at, started_at=excluded.started_at, stopped_at=excluded.stopped_at,
      error=excluded.error, log_json=excluded.log_json, updated_at=excluded.updated_at`)
    .run(rid, projectId, buildId, stack, status, Number(pid) || 0, Number(port) || 0, url, auth, installHash, installedAt, startedAt, stoppedAt, error, JSON.stringify(logs.slice(-300)), nowIso());
  return getRuntime(buildId);
}

export function updateRuntime(buildId, fields = {}) {
  const allowed = ['stack', 'status', 'pid', 'port', 'url', 'authorized_at', 'install_hash', 'installed_at', 'started_at', 'stopped_at', 'error', 'log_json'];
  const d = getDb();
  const sets = [];
  const vals = [];
  for (const [key, value] of Object.entries(fields)) {
    if (!allowed.includes(key)) continue;
    sets.push(`${key} = ?`);
    vals.push(key === 'log_json' && Array.isArray(value) ? JSON.stringify(value.slice(-300)) : (key === 'pid' || key === 'port' ? Number(value) || 0 : value));
  }
  if (!sets.length) return getRuntime(buildId);
  sets.push('updated_at = ?');
  vals.push(nowIso(), buildId);
  d.prepare(`UPDATE runtimes SET ${sets.join(', ')} WHERE build_id = ?`).run(...vals);
  return getRuntime(buildId);
}

export function hydrateAgentRun(row) {
  if (!row) return null;
  const run = plain(row);
  run.log = parseJson(run.log_json, []);
  run.changed_files = parseJson(run.changed_files_json, []);
  run.usage = parseJson(run.usage_json, {});
  run.progress = parseJson(run.progress_json, {});
  delete run.log_json;
  delete run.changed_files_json;
  delete run.usage_json;
  delete run.progress_json;
  return run;
}

export function hydrateTask(row) {
  if (!row) return null;
  const task = plain(row);
  task.attachments = parseJson(task.attachment_json, []);
  task.changed_files = parseJson(task.changed_files_json, []);
  delete task.attachment_json;
  delete task.changed_files_json;
  return task;
}

export function getProjectRepo(projectId) {
  return plain(getDb().prepare('SELECT * FROM project_repos WHERE project_id = ?').get(projectId));
}

export function saveProjectRepo({ projectId, repoPath, remoteUrl = '', branch = 'main', headSha = '', status = 'linked', memoryInitializedAt = '', error = '', lastCheckedAt = nowIso() }) {
  const existing = getProjectRepo(projectId);
  const ts = nowIso();
  getDb().prepare(`INSERT INTO project_repos
    (project_id,repo_path,remote_url,branch,head_sha,status,memory_initialized_at,last_checked_at,error,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(project_id) DO UPDATE SET
      repo_path=excluded.repo_path, remote_url=excluded.remote_url, branch=excluded.branch, head_sha=excluded.head_sha,
      status=excluded.status, memory_initialized_at=excluded.memory_initialized_at, last_checked_at=excluded.last_checked_at,
      error=excluded.error, updated_at=excluded.updated_at`)
    .run(projectId, repoPath, remoteUrl || '', branch || 'main', headSha || '', status || 'linked',
      memoryInitializedAt || existing?.memory_initialized_at || '', lastCheckedAt, error || '', existing?.created_at || ts, ts);
  return getProjectRepo(projectId);
}

export function updateProjectRepo(projectId, fields = {}) {
  const allowed = ['repo_path', 'remote_url', 'branch', 'head_sha', 'status', 'memory_initialized_at', 'last_checked_at', 'error'];
  const sets = [];
  const vals = [];
  for (const [key, value] of Object.entries(fields)) {
    if (!allowed.includes(key)) continue;
    sets.push(`${key} = ?`);
    vals.push(value);
  }
  if (!sets.length) return getProjectRepo(projectId);
  sets.push('updated_at = ?');
  vals.push(nowIso(), projectId);
  getDb().prepare(`UPDATE project_repos SET ${sets.join(', ')} WHERE project_id = ?`).run(...vals);
  return getProjectRepo(projectId);
}

export function getProjectPermissions(projectId) {
  const row = getDb().prepare('SELECT * FROM project_permissions WHERE project_id = ?').get(projectId);
  return {
    project_id: projectId,
    allow_production: Boolean(row?.allow_production),
    allow_deploy: Boolean(row?.allow_deploy),
    allow_other_repos: Boolean(row?.allow_other_repos),
    notes: row?.notes || '',
    updated_at: row?.updated_at || '',
  };
}

export function saveProjectPermissions(projectId, fields = {}) {
  const current = getProjectPermissions(projectId);
  const ts = nowIso();
  const value = {
    allow_production: fields.allow_production === undefined ? current.allow_production : Boolean(fields.allow_production),
    allow_deploy: fields.allow_deploy === undefined ? current.allow_deploy : Boolean(fields.allow_deploy),
    allow_other_repos: fields.allow_other_repos === undefined ? current.allow_other_repos : Boolean(fields.allow_other_repos),
    notes: fields.notes === undefined ? current.notes : String(fields.notes || ''),
  };
  getDb().prepare(`INSERT INTO project_permissions
    (project_id,allow_production,allow_deploy,allow_other_repos,notes,updated_at)
    VALUES (?,?,?,?,?,?)
    ON CONFLICT(project_id) DO UPDATE SET
      allow_production=excluded.allow_production, allow_deploy=excluded.allow_deploy,
      allow_other_repos=excluded.allow_other_repos, notes=excluded.notes, updated_at=excluded.updated_at`)
    .run(projectId, value.allow_production ? 1 : 0, value.allow_deploy ? 1 : 0, value.allow_other_repos ? 1 : 0, value.notes, ts);
  return getProjectPermissions(projectId);
}

export function getProjectTasks(projectId) {
  return getDb().prepare('SELECT * FROM project_tasks WHERE project_id = ? ORDER BY created_at DESC').all(projectId).map(hydrateTask);
}

export function getProjectTask(taskId) {
  return hydrateTask(getDb().prepare('SELECT * FROM project_tasks WHERE id = ?').get(taskId));
}

export function createProjectTask({ projectId, title, description, type = 'improvement', priority = 'normal', attachments = [] }) {
  const taskId = id('tsk');
  const ts = nowIso();
  getDb().prepare(`INSERT INTO project_tasks
    (id,project_id,title,description,type,priority,status,attachment_json,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(taskId, projectId, String(title || '').trim() || String(description || '').trim().slice(0, 80), String(description || ''),
      type || 'improvement', priority || 'normal', 'NEW', JSON.stringify(attachments || []), ts, ts);
  getDb().prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(ts, projectId);
  return getProjectTask(taskId);
}

export function updateProjectTask(taskId, fields = {}) {
  const allowed = ['title', 'description', 'type', 'priority', 'status', 'attachment_json', 'plan_md', 'result_md', 'branch', 'changed_files_json', 'agent_run_id', 'released_sha', 'accepted_at', 'applied_sha', 'source_head'];
  const sets = [];
  const vals = [];
  for (const [key, value] of Object.entries(fields)) {
    if (!allowed.includes(key)) continue;
    sets.push(`${key} = ?`);
    vals.push(key.endsWith('_json') && Array.isArray(value) ? JSON.stringify(value) : value);
  }
  if (!sets.length) return getProjectTask(taskId);
  sets.push('updated_at = ?');
  vals.push(nowIso(), taskId);
  getDb().prepare(`UPDATE project_tasks SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  return getProjectTask(taskId);
}

export function getAgentRuns(projectId, limit = 30) {
  return getDb().prepare('SELECT * FROM agent_runs WHERE project_id = ? ORDER BY created_at DESC LIMIT ?').all(projectId, Number(limit) || 30).map(hydrateAgentRun);
}

export function getAgentRun(runId) {
  return hydrateAgentRun(getDb().prepare('SELECT * FROM agent_runs WHERE id = ?').get(runId));
}

export function createAgentRun({ projectId, taskId = '', runner, requestedModel, requestedEffort, effectiveModel = '', effectiveEffort = '', status = 'QUEUED', phase = 'plan', contextSha256 = '' }) {
  const runId = id('run');
  const ts = nowIso();
  getDb().prepare(`INSERT INTO agent_runs
    (id,project_id,task_id,runner,requested_model,requested_effort,effective_model,effective_effort,status,phase,context_sha256,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(runId, projectId, taskId || '', runner || 'hermes', requestedModel || '', requestedEffort || '',
      effectiveModel || '', effectiveEffort || '', status, phase, contextSha256 || '', ts, ts);
  return getAgentRun(runId);
}

export function updateAgentRun(runId, fields = {}) {
  const allowed = ['task_id', 'runner', 'requested_model', 'requested_effort', 'effective_model', 'effective_effort', 'status', 'phase', 'pid', 'log_json', 'result_md', 'error', 'branch', 'worktree', 'changed_files_json', 'commit_sha', 'base_sha', 'accepted_at', 'applied_sha', 'source_head', 'context_sha256', 'usage_json', 'progress_json', 'started_at', 'finished_at'];
  const sets = [];
  const vals = [];
  for (const [key, value] of Object.entries(fields)) {
    if (!allowed.includes(key)) continue;
    sets.push(`${key} = ?`);
    if (key === 'log_json' && Array.isArray(value)) vals.push(JSON.stringify(value.slice(-500)));
    else if (key === 'changed_files_json' && Array.isArray(value)) vals.push(JSON.stringify(value));
    else if (key === 'usage_json' && value && typeof value === 'object') vals.push(JSON.stringify(value));
    else if (key === 'progress_json' && value && typeof value === 'object') vals.push(JSON.stringify(value));
    else if (key === 'pid') vals.push(Number(value) || 0);
    else vals.push(value);
  }
  if (!sets.length) return getAgentRun(runId);
  sets.push('updated_at = ?');
  vals.push(nowIso(), runId);
  getDb().prepare(`UPDATE agent_runs SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  return getAgentRun(runId);
}

export function getAgentCapabilities(runnerName) {
  const row = getDb().prepare('SELECT * FROM agent_capabilities WHERE runner = ?').get(runnerName);
  if (!row) return null;
  return { ...plain(row), payload: parseJson(row.payload_json, {}) };
}

export function saveAgentCapabilities(runnerName, payload, error = '') {
  const ts = nowIso();
  getDb().prepare(`INSERT INTO agent_capabilities (runner,payload_json,fetched_at,error) VALUES (?,?,?,?)
    ON CONFLICT(runner) DO UPDATE SET payload_json=excluded.payload_json, fetched_at=excluded.fetched_at, error=excluded.error`)
    .run(runnerName, JSON.stringify(payload || {}), ts, error || '');
  return getAgentCapabilities(runnerName);
}

export function getReleases(projectId) {
  return getDb().prepare('SELECT * FROM project_releases WHERE project_id = ? ORDER BY created_at DESC').all(projectId)
    .map((r) => ({ ...plain(r), checks: parseJson(r.checks_json, []), evidence: parseJson(r.evidence_json, []) }));
}

export function saveRelease({ projectId, version, environment = 'preview', sha = '', url = '', prUrl = '', summary = '', checks = [], evidence = [], rollback = '', releasedAt = '' }) {
  const rid = id('rel');
  getDb().prepare(`INSERT INTO project_releases
    (id,project_id,version,environment,sha,url,pr_url,summary,checks_json,evidence_json,rollback,released_at,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(rid, projectId, version || '', environment || 'preview', sha || '', url || '', prUrl || '', summary || '',
      JSON.stringify(checks || []), JSON.stringify(evidence || []), rollback || '', releasedAt || '', nowIso());
  return getReleases(projectId)[0];
}

export function saveReview({ projectId, buildId, status, report }) {
  const rid = id('rev');
  getDb().prepare('INSERT INTO reviews (id,project_id,build_id,status,report_json,created_at) VALUES (?,?,?,?,?,?)')
    .run(rid, projectId, buildId, status, JSON.stringify(report), nowIso());
  getDb().prepare(`UPDATE projects SET status = 'reviewed', updated_at = ? WHERE id = ?`).run(nowIso(), projectId);
  return getReview(rid);
}

export function getReview(rid) {
  const row = getDb().prepare('SELECT * FROM reviews WHERE id = ?').get(rid);
  if (!row) return null;
  return { ...plain(row), report: parseJson(row.report_json, {}) };
}

export function getReviews(projectId) {
  return getDb().prepare('SELECT * FROM reviews WHERE project_id = ? ORDER BY created_at DESC').all(projectId)
    .map((r) => ({ ...plain(r), report: parseJson(r.report_json, {}) }));
}

export function createRun(projectId, sources) {
  const runId = id('run');
  getDb().prepare('INSERT INTO search_runs (id,project_id,status,sources_json,log_json,started_at) VALUES (?,?,?,?,?,?)')
    .run(runId, projectId, 'running', JSON.stringify(sources || {}), '[]', nowIso());
  return runId;
}

export function appendRunLog(runId, entry) {
  const row = getDb().prepare('SELECT log_json FROM search_runs WHERE id = ?').get(runId);
  const log = parseJson(row?.log_json, []);
  log.push(entry);
  getDb().prepare('UPDATE search_runs SET log_json = ? WHERE id = ?').run(JSON.stringify(log), runId);
}

export function finishRun(runId, { status, sources }) {
  getDb().prepare('UPDATE search_runs SET status = ?, sources_json = ?, finished_at = ? WHERE id = ?')
    .run(status, JSON.stringify(sources || {}), nowIso(), runId);
}

export function exportBundle(pid) {
  const project = getProject(pid);
  if (!project) return null;
  const d = getDb();
  const candidates = getCandidates(pid).map((c) => {
    const { raw, ...rest } = c;
    return { ...rest, raw: { source_url: raw?.html_url || raw?.detail_url || '', verified_at: raw?.verified_at || null } };
  });
  const bundle = {
    schema: 'sapun-site-studio/export/v1',
    exported_at: nowIso(),
    project: {
      id: project.id, name: project.name, client: project.client, brief_text: project.brief_text,
      brief: project.brief, status: project.status, created_at: project.created_at,
    },
    candidates,
    selection: project.selection ? {
      candidate_id: project.selection.candidate_id, candidate_name: project.selection.candidate?.name,
      pinned_commit: project.selection.pinned_commit, version_pin: project.selection.version_pin,
      license: project.selection.license, license_url: project.selection.license_url,
      allowed: project.selection.allowed, notes: project.selection.notes, approved_at: project.selection.approved_at,
      screenshots: project.selection.screenshot_manifest,
    } : null,
    lock: project.lock?.content_md || null,
    builds: project.builds.map((b) => ({ id: b.id, status: b.status, workspace_path: b.workspace_path, created_at: b.created_at })),
    reviews: project.reviews.map((r) => ({ id: r.id, status: r.status, report: r.report, created_at: r.created_at })),
    tasks: project.tasks.map((task) => ({
      ...task,
      attachments: exportTaskAttachmentsSync({ projectId: project.id, taskId: task.id, task }),
    })),
  };
  d.prepare('SELECT 1').get();
  return bundle;
}
