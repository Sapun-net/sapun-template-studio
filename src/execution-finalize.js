// Shared by the agent worker (right after a run) and by "recheck without AI" for a saved result.
import { getAgentRun, getProjectTask, updateAgentRun, updateProjectTask } from './db.js';
import { updateMemoryAfterTask } from './project-memory.js';
import { statusWorktree, commitWorktree } from './worktree.js';
import { settleProtectedChanges } from './protected-files.js';
import { nowIso } from './util.js';

/**
 * Takes protected changes out of the result (kept as owner proposals), then
 * commits what remains and moves the run to REVIEW. No AI is involved.
 */
export async function finalizeExecution({ run, task, project, worktree, branch, baseHead, resultText = '', effectiveModel = '',
  tokens = null, sessions = 1, checkpoint = null, onProtected = () => {}, recheck = false }) {
  const { proposals } = await settleProtectedChanges({ run, worktree, baseHead });
  if (proposals.length) onProtected(proposals);
  const afterAgent = await statusWorktree(worktree, baseHead);
  const changedBeforeMemory = afterAgent.files;
  if (!changedBeforeMemory.length && afterAgent.head === baseHead) {
    throw new Error(proposals.length
      ? 'Агент изменил только защищённые файлы. Эти изменения сохранены как предложения владельцу; результата для проверки нет.'
      : 'Агент завершился, но не изменил ни одного файла. Задача не считается выполненной.');
  }
  await updateMemoryAfterTask({
    repoPath: worktree, project, task: { ...task, status: 'REVIEW' }, run: { ...run, worktree, branch },
    changedFiles: changedBeforeMemory.map((f) => f.path), commitSha: '', summary: resultText.slice(0, 4000),
  });
  const committed = await commitWorktree(worktree, `studio: ${task.title}`, baseHead);
  const after = await statusWorktree(worktree, baseHead);
  const current = getAgentRun(run.id);
  updateAgentRun(run.id, {
    status: 'REVIEW', phase: 'review', pid: 0, result_md: resultText || current?.result_md || '',
    effective_model: current?.effective_model || effectiveModel, changed_files_json: committed.changedFiles,
    commit_sha: committed.commitSha, ...(tokens ? { usage_json: tokens } : {}), finished_at: nowIso(), error: '',
    progress_json: {
      ...(current?.progress || {}), sessions, checkpoint, meaningful: true, lastError: '', lastErrorCode: '',
      last_progress_at: nowIso(), target: worktree, branch, ...(recheck ? { rechecked_without_ai_at: nowIso() } : {}),
    },
  });
  updateProjectTask(task.id, {
    status: 'REVIEW', result_md: resultText || getProjectTask(task.id)?.result_md || '', branch,
    changed_files_json: committed.changedFiles, released_sha: committed.commitSha,
  });
  return { committed, after, proposals };
}
