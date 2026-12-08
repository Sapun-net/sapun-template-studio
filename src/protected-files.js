// Protected template files: the agent may read them, never change them directly.
// A change the agent wanted is captured as an exact, hash-bound proposal for a separate owner decision.
import fsp from 'node:fs/promises';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getDb } from './db.js';
import { id, nowIso } from './util.js';

const execFileP = promisify(execFile);

export const PROTECTED_PATTERNS = [
  /(^|\/)TEMPLATE-LOCK\.md$/i,
  /(^|\/)docs\/template-reference\//i,
  // Design Library: approved brand rules, manifests, hashes and baselines are owner-controlled
  /(^|\/)library\/[^/]+\/brand\.json$/i,
  /(^|\/)library\/[^/]+\/(sections|components|pages)\/[^/]+\/(section|component|page)\.json$/i,
  /(^|\/)library\/[^/]+\/base\.css$/i,
  /(^|\/)library\/[^/]+\/content\//i,
  /(^|\/)library\/[^/]+\/library\.lock\.json$/i,
  /(^|\/)library\/[^/]+\/baselines\//i,
];
export const PROTECTED_DESCRIPTION = [
  'docs/template-reference/TEMPLATE-LOCK.md',
  'docs/template-reference/** (эталоны и скриншоты шаблона)',
  'library/<brand>/brand.json (токены, пороги и замысел бренда)',
  'library/<brand>/{sections,components,pages}/**/(section|component|page).json (манифесты утверждённых компонентов)',
  'library/<brand>/base.css (общие базовые стили бренда)',
  'library/<brand>/content/** (утверждённые тексты для сборки)',
  'library/<brand>/library.lock.json и library/<brand>/baselines/** (хеши и эталонные снимки)',
];
export const PROTECTED_ERROR = /Защищённый TEMPLATE-LOCK\.md изменён агентом/;

export const isProtectedPath = (file) => PROTECTED_PATTERNS.some((pattern) => pattern.test(String(file || '').replace(/\\/g, '/')));
export const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

const MENTION = /TEMPLATE-LOCK|Template Lock|docs\/template-reference/i;
const WRITE = /(измен|добав|внест|внес|заполн|обнов|запис|редактир|правк|фиксир|удален|исправлен|дополн|строк[а-яё]*\s+в\s+журнал|\b(?:edit|update|modify|add|append|write|fill|change)\b)/i;
const NEGATED = /(не\s+(?:измен|мен|трог|правит|редактир)|без\s+измен|не\s+будет\s+измен|запрещ|\b(?:do not|never|must not)\b)/i;

/**
 * Plan lines that ask to write a protected file. Approving the plan never grants
 * that permission; the owner sees these lines before approving.
 */
export function planProtectedConflicts(planMd) {
  const found = [];
  String(planMd || '').split(/\r?\n/).forEach((line, index) => {
    if (!MENTION.test(line) || !WRITE.test(line) || NEGATED.test(line)) return;
    const ledger = /журнал|отклонен|deviation/i.test(line);
    found.push({ line: index + 1, text: line.trim().slice(0, 400), intent: ledger ? 'deviation_log' : 'rule_change',
      path: /TEMPLATE-LOCK|Template Lock/i.test(line) ? 'docs/template-reference/TEMPLATE-LOCK.md' : 'docs/template-reference/' });
  });
  return found;
}

export function protectedPromptSection() {
  return `\n\n# PROTECTED FILES (READ ONLY, HIGHEST PRIORITY)\nЭти пути защищены и закрыты для записи: ${PROTECTED_DESCRIPTION.join('; ')}. Читай их, но не изменяй, не переименовывай и не удаляй, даже если утверждённый план просит внести туда запись. Это ограничение важнее плана. Если изменение защищённого файла нужно, не вноси его: опиши точный текст предложения в итоговом отчёте. Studio сохранит предложение отдельно, а владелец примет по нему решение.`;
}

async function git(cwd, args, { allowFailure = false, input } = {}) {
  try {
    const child = execFileP('git', ['-C', cwd, ...args], { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
    if (input !== undefined) { child.child.stdin.end(input); }
    return (await child).stdout;
  } catch (error) {
    if (allowFailure) return null;
    throw new Error(`git ${args.join(' ')}: ${String(error.stderr || error.message).trim()}`);
  }
}

async function listProtectedFiles(dir) {
  const out = [];
  async function walk(current) {
    let entries = [];
    try { entries = await fsp.readdir(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && isProtectedPath(path.relative(dir, full))) out.push(full);
    }
  }
  await walk(dir);
  return out;
}

/** Best-effort prevention: make protected files read-only for the agent. Detection below is authoritative. */
export async function lockProtectedFiles(worktree) {
  const locked = [];
  for (const file of await listProtectedFiles(worktree)) {
    try {
      const { mode } = await fsp.stat(file);
      await fsp.chmod(file, mode & ~0o222);
      locked.push([file, mode]);
    } catch { /* the post-run check still catches a change */ }
  }
  return async () => { for (const [file, mode] of locked) await fsp.chmod(file, mode).catch(() => {}); };
}

async function changedPaths(worktree, baseHead) {
  const tracked = await git(worktree, ['diff', '--name-only', '--no-renames', baseHead], { allowFailure: true });
  const untracked = await git(worktree, ['ls-files', '--others', '--exclude-standard']);
  return [...new Set([...(tracked || '').split('\n'), ...untracked.split('\n')].filter(Boolean))].filter(isProtectedPath);
}

async function baseContent(worktree, baseHead, file) {
  return git(worktree, ['show', `${baseHead}:${file}`], { allowFailure: true });
}

/** `rule_change` or `deviation_log`: a hunk that only touches the deviation ledger is a log entry, not a rule edit. */
export function classifyPatch(baseText, patch) {
  if (baseText === null) return 'rule_change';
  const lines = baseText.split('\n');
  let start = -1;
  let end = lines.length;
  lines.forEach((line, index) => {
    if (start === -1 && /^#{1,6}\s.*(отклонен|deviation)/i.test(line)) start = index + 1;
    else if (start !== -1 && end === lines.length && /^#{1,6}\s/.test(line)) end = index;
  });
  if (start === -1) return 'rule_change';
  const hunks = [...patch.matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/gm)];
  if (!hunks.length) return 'rule_change';
  const inside = hunks.every((hunk) => {
    const first = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    const from = count === 0 ? first + 1 : first;
    const to = count === 0 ? first + 1 : first + count - 1;
    return from > start && to <= end + 1;
  });
  const touchesRows = [...patch.split('\n')].filter((line) => /^[+-](?![+-])/.test(line)).every((line) => /^[+-]\s*(\||$)/.test(line));
  return inside && touchesRows ? 'deviation_log' : 'rule_change';
}

export const KIND_LABEL = { rule_change: 'Изменение правил шаблона', deviation_log: 'Запись в журнале отклонений' };

function saveProposal(fields) {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM protected_proposals WHERE run_id = ? AND path = ? AND patch_sha256 = ?')
    .get(fields.runId, fields.path, fields.patchSha256);
  if (existing) return existing;
  const proposalId = id('prot');
  db.prepare(`INSERT INTO protected_proposals (id,project_id,task_id,run_id,path,kind,base_sha256,proposed_sha256,patch,patch_sha256,status,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,'pending',?)`).run(proposalId, fields.projectId, fields.taskId, fields.runId, fields.path, fields.kind,
    fields.baseSha256, fields.proposedSha256, fields.patch, fields.patchSha256, nowIso());
  db.prepare('INSERT INTO protected_decisions (id,proposal_id,decision,note,patch_sha256,at) VALUES (?,?,?,?,?,?)')
    .run(id('dec'), proposalId, 'proposed', 'Агент изменил защищённый файл. Изменение изъято из результата и сохранено отдельно.', fields.patchSha256, nowIso());
  return db.prepare('SELECT * FROM protected_proposals WHERE id = ?').get(proposalId);
}

/**
 * Takes every protected change out of the worktree: stores the exact diff as a
 * pending proposal and restores the file from the base commit. Everything else
 * the agent did is left untouched.
 */
export async function settleProtectedChanges({ run, worktree, baseHead }) {
  const paths = await changedPaths(worktree, baseHead);
  const proposals = [];
  for (const file of paths) {
    const base = await baseContent(worktree, baseHead, file);
    const abs = path.join(worktree, file);
    let proposed = null;
    try { proposed = await fsp.readFile(abs); } catch { /* deleted */ }
    let patch = await git(worktree, ['diff', '--no-ext-diff', '--unified=3', '--no-renames', baseHead, '--', file], { allowFailure: true }) || '';
    if (!patch && proposed !== null) {
      // A new file: build the patch against an empty base.
      patch = await execFileP('git', ['diff', '--no-index', '--unified=3', '--', os.devNull, abs], { maxBuffer: 16 * 1024 * 1024 })
        .then((r) => r.stdout, (error) => error.stdout || '');
      patch = patch.replaceAll(abs, `/${file}`).replace(/^diff --git .*$/m, `diff --git a/${file} b/${file}`);
    }
    if (!patch) continue; // mode-only or no-op change
    const proposal = saveProposal({
      projectId: run.project_id, taskId: run.task_id, runId: run.id, path: file,
      kind: classifyPatch(base, patch), baseSha256: base === null ? '' : sha256(base),
      proposedSha256: proposed === null ? '' : sha256(proposed), patch, patchSha256: sha256(patch),
    });
    proposals.push(proposal);
    if (base !== null) await git(worktree, ['checkout', baseHead, '--', file]);
    else {
      await git(worktree, ['rm', '-f', '-q', '--cached', '--ignore-unmatch', '--', file], { allowFailure: true });
      await fsp.rm(abs, { force: true });
    }
  }
  return { proposals, restored: paths };
}

export const getProposals = (runId) => getDb().prepare('SELECT * FROM protected_proposals WHERE run_id = ? ORDER BY created_at, rowid').all(runId)
  .map((row) => ({ ...row, kind_label: KIND_LABEL[row.kind] || row.kind,
    history: getDb().prepare('SELECT decision,note,patch_sha256,at FROM protected_decisions WHERE proposal_id = ? ORDER BY at, rowid').all(row.id) }));
export const getProposal = (proposalId) => getDb().prepare('SELECT * FROM protected_proposals WHERE id = ?').get(proposalId) || null;

/** Records an owner decision. It only counts for this file, this base and this exact patch. */
export function decideProposal(proposalId, { decision, patchSha256, path: file, note = '' }) {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const proposal = getProposal(proposalId);
    if (!proposal) throw Object.assign(new Error('Предложение не найдено.'), { status: 404 });
    if (!['approve', 'reject'].includes(decision)) throw Object.assign(new Error('Неизвестное решение.'), { status: 400 });
    if (proposal.status !== 'pending') throw Object.assign(new Error(`Решение уже принято: ${proposal.status}.`), { status: 409 });
    if (patchSha256 !== proposal.patch_sha256 || file !== proposal.path) {
      throw Object.assign(new Error('Решение относится к другому файлу или другому diff. Откройте предложение заново.'), { status: 409 });
    }
    const status = decision === 'approve' ? 'approved' : 'rejected';
    db.prepare('UPDATE protected_proposals SET status = ?, decided_at = ?, decision_note = ? WHERE id = ?')
      .run(status, nowIso(), String(note).slice(0, 1000), proposalId);
    db.prepare('INSERT INTO protected_decisions (id,proposal_id,decision,note,patch_sha256,at) VALUES (?,?,?,?,?,?)')
      .run(id('dec'), proposalId, status, String(note).slice(0, 1000), proposal.patch_sha256, nowIso());
    db.exec('COMMIT');
    return getProposal(proposalId);
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

/**
 * Applies an approved proposal to a reviewed worktree as its own commit.
 * Refuses when the file is no longer exactly what the owner saw, or when the
 * result differs from the approved content.
 */
export async function applyProposal(proposalId, worktree) {
  const db = getDb();
  const proposal = getProposal(proposalId);
  if (!proposal) throw Object.assign(new Error('Предложение не найдено.'), { status: 404 });
  if (proposal.status !== 'approved') throw Object.assign(new Error('Применять можно только одобренное предложение.'), { status: 409 });
  if (sha256(proposal.patch) !== proposal.patch_sha256) throw Object.assign(new Error('Сохранённый diff повреждён: хеш не совпадает с тем, что видел владелец.'), { status: 409 });
  // Atomic claim: concurrent apply requests cannot both proceed.
  const claimed = db.prepare("UPDATE protected_proposals SET status = 'applying' WHERE id = ? AND status = 'approved'").run(proposal.id).changes;
  if (!claimed) throw Object.assign(new Error('Применение уже выполняется или завершено.'), { status: 409 });
  const tmp = path.join(os.tmpdir(), `studio-protected-${proposal.id}.patch`);
  let ok = false;
  try {
    const current = await git(worktree, ['show', `HEAD:${proposal.path}`], { allowFailure: true });
    if ((current === null ? '' : sha256(current)) !== proposal.base_sha256) {
      throw Object.assign(new Error('Файл в worktree уже отличается от версии, к которой относилось решение владельца.'), { status: 409 });
    }
    await fsp.writeFile(tmp, proposal.patch);
    // `--include` confines the patch to the approved file even if its text names other paths.
    await git(worktree, ['apply', '--check', `--include=${proposal.path}`, tmp]);
    await git(worktree, ['apply', `--include=${proposal.path}`, tmp]);
    const written = await fsp.readFile(path.join(worktree, proposal.path)).catch(() => null);
    const dirty = (await git(worktree, ['status', '--porcelain'])).split('\n').filter(Boolean).map((line) => line.slice(3));
    if ((written === null ? '' : sha256(written)) !== proposal.proposed_sha256 || dirty.some((file) => file !== proposal.path)) {
      await git(worktree, ['checkout', 'HEAD', '--', '.'], { allowFailure: true });
      throw Object.assign(new Error('Результат применения не совпал с одобренным содержимым. Файл возвращён.'), { status: 409 });
    }
    await git(worktree, ['add', '--', proposal.path]);
    await git(worktree, ['-c', 'user.name=SAPUN Site Studio', '-c', 'user.email=studio@localhost', 'commit', '-m',
      `studio: owner-approved change to ${proposal.path} (${proposal.id})`]);
    const commit = (await git(worktree, ['rev-parse', 'HEAD'])).trim();
    db.prepare("UPDATE protected_proposals SET status = 'applied', applied_commit = ? WHERE id = ?").run(commit, proposal.id);
    db.prepare('INSERT INTO protected_decisions (id,proposal_id,decision,note,patch_sha256,at) VALUES (?,?,?,?,?,?)')
      .run(id('dec'), proposal.id, 'applied', `Применено отдельным коммитом ${commit.slice(0, 12)}.`, proposal.patch_sha256, nowIso());
    ok = true;
    return { commit, proposal: getProposal(proposal.id) };
  } finally {
    if (!ok) db.prepare("UPDATE protected_proposals SET status = 'approved' WHERE id = ? AND status = 'applying'").run(proposal.id);
    await fsp.rm(tmp, { force: true });
  }
}
