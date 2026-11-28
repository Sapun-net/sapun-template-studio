import path from 'node:path';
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

export async function commitWorktree(worktree, message, baseHead = '') {
  const status = await statusWorktree(worktree, baseHead);
  if (!status.worktreeChanges.length) return { commitSha: status.head, changedFiles: status.files, alreadyClean: true };
  await git(worktree, ['add', '-A']);
  await git(worktree, ['-c', 'user.name=SAPUN Site Studio', '-c', 'user.email=studio@localhost', 'commit', '-m', message]);
  const commitSha = (await git(worktree, ['rev-parse', 'HEAD'])).output;
  const final = await statusWorktree(worktree, baseHead);
  return { commitSha, changedFiles: final.files, alreadyClean: false };
}

export async function diffPatch(worktree, baseHead) {
  if (!baseHead) return '';
  const { output } = await git(worktree, ['diff', '--binary', baseHead], { allowFailure: true });
  return output;
}

export async function removeWorktree(worktree, repoPath) {
  await git(repoPath, ['worktree', 'remove', '--force', worktree], { allowFailure: true });
}
