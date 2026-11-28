import path from 'node:path';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import { execFileP, ensureDir, id, slugify } from './util.js';
import { inspectRepo } from './project-memory.js';

async function git(cwd, args, { allowFailure = false } = {}) {
  try {
    const { stdout } = await execFileP('git', ['-C', cwd, ...args], { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 });
    return { ok: true, output: stdout.trim() };
  } catch (err) {
    if (allowFailure) return { ok: false, output: '', error: String(err.stderr || err.message).trim() };
    throw new Error(`git ${args.join(' ')}: ${String(err.stderr || err.message).trim()}`);
  }
}

export async function createWorktree({ repoPath, taskId, title = '', worktreesDir }) {
  const state = await inspectRepo(repoPath);
  if (!state.head) throw new Error('В репозитории нет HEAD commit; сначала создайте первый коммит');
  const base = path.resolve(worktreesDir);
  ensureDir(base);
  const slug = slugify(`${title || 'task'}-${taskId}`).slice(0, 40);
  const branch = `studio/${slug}-${id().slice(0, 5)}`;
  const dir = path.join(base, `${slug}-${id().slice(0, 5)}`);
  await git(state.path, ['worktree', 'add', '-b', branch, dir, state.head]);
  return { repoPath: state.path, worktree: dir, branch, baseHead: state.head, baseBranch: state.branch };
}

export async function createPlanSandbox({ repoPath, plansDir, runId }) {
  const state = await inspectRepo(repoPath);
  if (!state.head) throw new Error('В репозитории нет HEAD commit; план невозможен');
  const base = path.resolve(plansDir);
  ensureDir(base);
  const dir = path.join(base, `plan-${String(runId || id()).replace(/[^a-z0-9_-]/gi, '-')}-${id().slice(0, 5)}`);
  await git(state.path, ['worktree', 'add', '--detach', dir, state.head]);
  return { repoPath: state.path, path: dir, head: state.head, branch: state.branch };
}

export async function removePlanSandbox({ repoPath, path: dir }) {
  if (!dir) return;
  await git(repoPath, ['worktree', 'remove', '--force', dir], { allowFailure: true });
}

export async function statusWorktree(worktree, baseHead = '') {
  const porcelain = await git(worktree, ['status', '--porcelain=v1']);
  const files = porcelain.output ? porcelain.output.split('\n').filter(Boolean).map((line) => {
    const status = line.slice(0, 2).trim();
    const file = line.slice(2).trim().replace(/^"|"$/g, '');
    return { status, path: file };
  }) : [];
  const head = (await git(worktree, ['rev-parse', 'HEAD'])).output;
  let allFiles = files;
  if (baseHead && head !== baseHead) {
    const committed = await git(worktree, ['diff', '--name-status', baseHead, 'HEAD'], { allowFailure: true });
    const byPath = new Map(files.map((f) => [f.path, f]));
    if (committed.ok) {
      for (const line of committed.output.split('\n').filter(Boolean)) {
        const [status, ...parts] = line.split('\t');
        const file = parts.join('\t');
        if (!byPath.has(file)) byPath.set(file, { status: status.trim(), path: file });
      }
    }
    allFiles = [...byPath.values()];
  }
  const diffStat = (await git(worktree, ['diff', '--stat', baseHead || 'HEAD'], { allowFailure: true })).output;
  const stagedStat = (await git(worktree, ['diff', '--stat', '--cached'], { allowFailure: true })).output;
  return { files: allFiles, worktreeChanges: files, head, baseHead, diffStat: [diffStat, stagedStat].filter(Boolean).join('\n') };
}

/**
 * A progress signal based on repository state, not on turn/token/time budgets.
 * It includes the diff and the stat metadata of untracked files so repeated
 * no-op sessions can be detected without imposing a maximum amount of work.
 */
export async function worktreeFingerprint(worktree, baseHead = '') {
  const status = await git(worktree, ['status', '--porcelain=v1'], { allowFailure: true });
  const diff = await git(worktree, ['diff', '--binary', baseHead || 'HEAD'], { allowFailure: true });
  const head = await git(worktree, ['rev-parse', 'HEAD'], { allowFailure: true });
  const untracked = status.output.split('\n')
    .filter((line) => line.startsWith('?? '))
    .map((line) => line.slice(3).trim().replace(/^"|"$/g, ''));
  const untrackedMeta = [];
  for (const file of untracked) {
    const st = await fsp.lstat(path.join(worktree, file)).catch(() => null);
    if (st) untrackedMeta.push(`${file}:${st.size}:${st.mtimeMs}`);
  }
  const digest = crypto.createHash('sha256')
    .update(head.output)
    .update('\0')
    .update(status.output)
    .update('\0')
    .update(diff.output)
    .update('\0')
    .update(untrackedMeta.join('\n'))
    .digest('hex');
  return { digest, head: head.output, files: status.output ? status.output.split('\n').filter(Boolean).length : 0, diffStat: (await git(worktree, ['diff', '--stat', baseHead || 'HEAD'], { allowFailure: true })).output };
}

export async function worktreeProgressSummary(worktree, baseHead = '') {
  const state = await statusWorktree(worktree, baseHead);
  const fingerprint = await worktreeFingerprint(worktree, baseHead);
  return {
    fingerprint: fingerprint.digest,
    head: state.head,
    files: state.files.map((f) => f.path).slice(0, 200),
    changedCount: state.files.length,
    diffStat: state.diffStat,
  };
}

export async function commitWorktree(worktree, message, baseHead = '') {
  const status = await statusWorktree(worktree, baseHead);
  if (!status.worktreeChanges.length) return { commitSha: status.head, changedFiles: status.files, alreadyClean: true };
  await git(worktree, ['add', '-A']);
  await git(worktree, ['-c', 'user.name=SAPUN Site Studio', '-c', 'user.email=studio@localhost', 'commit', '-m', message]);
  const commitSha = (await git(worktree, ['rev-parse', 'HEAD'])).output;
  const final = await statusWorktree(worktree, baseHead);
  return { commitSha, changedFiles: final.files, alreadyClean: false };
}

function safeRelative(file) {
  const normalized = String(file || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.split('/').includes('..') || normalized.startsWith('.git/') || normalized === '.git') {
    throw new Error(`Небезопасный путь изменения: ${file}`);
  }
  return normalized;
}

/**
 * Explicit owner integration: copy only code/config files from the reviewed
 * worktree commit into the current source branch. Refuses if source HEAD moved
 * since worktree creation, so a stale agent result cannot overwrite newer code.
 * Project-memory docs are deliberately left to updateMemoryAfterTask, so
 * source history is not overwritten by the AI branch snapshot.
 */
export async function integrateWorktree({ repoPath, worktree, commitSha, baseHead, files = [], message = 'studio: integrate AI changes' }) {
  if (!baseHead) throw new Error('Не зафиксирован base HEAD AI-ветки; применение отменено.');
  const source = await inspectRepo(repoPath);
  if (!source.head) throw new Error('Source repository не имеет HEAD');
  if (source.head !== baseHead) {
    throw new Error(`Source HEAD изменился после создания AI-ветки (${baseHead} → ${source.head}). Применение отменено без изменения файлов; перезапустите задачу на актуальном HEAD.`);
  }
  if (source.dirty) throw new Error('Source repository содержит незакоммиченные изменения. Сначала зафиксируйте или уберите их; интеграция отменена.');
  const worktreeState = await inspectRepo(worktree);
  if (worktreeState.error) throw new Error(worktreeState.error);
  await git(worktree, ['cat-file', '-e', `${commitSha}^{commit}`]);
  const operations = [];
  for (const entry of files) {
    const file = safeRelative(typeof entry === 'string' ? entry : entry?.path || '');
    if (file === 'AGENTS.md' || file.startsWith('docs/project-memory/') || file === 'docs/project-memory') continue;
    const status = typeof entry === 'string' ? '' : String(entry.status || '').toUpperCase();
    operations.push({ file, isDelete: status.includes('D') });
  }
  if (!operations.length) throw new Error('В run нет файлов кода для интеграции (память проекта обновляется отдельно)');
  // Preflight every path before touching the source working tree.
  for (const op of operations) {
    if (!op.isDelete) await git(worktree, ['cat-file', '-e', `${commitSha}:${op.file}`]);
  }
  const applyFiles = [];
  for (const op of operations) {
    if (op.isDelete) {
      await git(source.path, ['rm', '--ignore-unmatch', '--', op.file], { allowFailure: true });
    } else {
      await git(source.path, ['checkout', commitSha, '--', op.file]);
    }
    applyFiles.push(op.file);
  }
  if (!applyFiles.length) throw new Error('В run нет файлов кода для интеграции (память проекта обновляется отдельно)');
  const changed = await git(source.path, ['status', '--porcelain=v1']);
  if (!changed.output) throw new Error('После применения не осталось изменений для commit');
  await git(source.path, ['-c', 'user.name=SAPUN Site Studio', '-c', 'user.email=studio@localhost', 'commit', '-m', message]);
  const appliedSha = (await git(source.path, ['rev-parse', 'HEAD'])).output;
  return { appliedSha, files: applyFiles, changedFiles: applyFiles, sourceHead: appliedSha };
}

export async function diffPatch(worktree, baseHead) {
  if (!baseHead) return '';
  const { output } = await git(worktree, ['diff', '--binary', baseHead], { allowFailure: true });
  return output;
}

export async function removeWorktree(worktree, repoPath) {
  await git(repoPath, ['worktree', 'remove', '--force', worktree], { allowFailure: true });
}
