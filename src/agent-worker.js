import path from 'node:path';
import { realpath } from 'node:fs/promises';
import { getAgentRun, getProject, getProjectTask, updateAgentRun, updateProjectTask } from './db.js';
import { getAttempt, attemptHeartbeat, finishAttempt, setAttemptActivity, recordEvent, setAttemptWorktree } from './agent-state.js';
import { planWithHermes, executeWithHermes, stopRun } from './agent-runner.js';
import { inspectRepo, buildAgentContext, updateMemoryAfterTask } from './project-memory.js';
import { createWorktree, createPlanSandbox, removePlanSandbox, statusWorktree, commitWorktree } from './worktree.js';
import { sanitizeDiagnostic } from './hermes-stream.js';
import { approvedPlanSteps, updatePlanSteps } from './plan-tracking.js';
import { DATA_DIR, nowIso } from './util.js';

function errorStatus(error) {
  if (error.code === 'STOPPED') return 'STOPPED';
  return error.code === 'UNCONFIRMED' ? 'UNCONFIRMED' : 'ERROR';
}

async function runPlanJob({ run, task, repo, discovery, visionAttachments, context, log, attemptId, control }) {
  const { onLog, onProgress } = callbacks(run.id, attemptId);
  let sandbox = null;
  try {
    control.checkStop();
    sandbox = await createPlanSandbox({
      repoPath: repo.repo_path, plansDir: path.join(DATA_DIR, 'plan-worktrees'), runId: run.id,
    });
    updateAgentRun(run.id, { worktree: sandbox.path });
    const result = await planWithHermes({
      discovery, model: run.requested_model, effort: run.requested_effort,
      context: context.text, task, repoPath: repo.repo_path, planDir: sandbox.path, runId: run.id,
      onLog, onPid: (pid) => updateAgentRun(run.id, { pid }), attachments: visionAttachments, onProgress, control,
    });
    updateAgentRun(run.id, {
      status: 'PLANNED', phase: 'plan', pid: 0, result_md: result.text,
      effective_model: getAgentRun(run.id)?.effective_model || result.effectiveModel,
      usage_json: result.tokens || {}, finished_at: nowIso(), worktree: '',
      progress_json: {
        ...(getAgentRun(run.id)?.progress || {}), sessions: result.sessions || 1,
        checkpoint: result.checkpoint || null, meaningful: true, last_progress_at: nowIso(),
      },
    });
    updateProjectTask(task.id, { status: 'PLANNED', plan_md: result.text, agent_run_id: run.id });
    return { run: getAgentRun(run.id), plan: result.text, images: result.images };
  } catch (err) {
    updateAgentRun(run.id, {
      status: errorStatus(err), pid: 0, error: err.message, finished_at: nowIso(),
      worktree: err.code === 'UNCONFIRMED' ? (sandbox?.path || '') : '',
      progress_json: {
        ...(getAgentRun(run.id)?.progress || {}), sessions: err.sessions || 1,
        checkpoint: err.checkpoint || getAgentRun(run.id)?.progress?.checkpoint || null,
        lastError: err.message, lastErrorCode: err.code || 'ERROR',
      },
    });
    throw err;
  } finally {
    if (sandbox && getAgentRun(run.id)?.status !== 'UNCONFIRMED') await removePlanSandbox({ repoPath: sandbox.repoPath, path: sandbox.path });
  }

}

async function runExecutionJob({ projectId, project, runId, repo, discovery, visionAttachments, worktreeInfo = null, log, resumed = false, attemptId, control }) {
  const run = getAgentRun(runId);
  if (!run) throw new Error('AI run не найден');
  const task = getProjectTask(run.task_id);
  if (!task) throw new Error('Задача не найдена');
  let active = worktreeInfo;
  let sourceBefore = null;
  try {
    if (!active) {
      active = await createWorktree({
        repoPath: repo.repo_path, taskId: task.id, title: task.title,
        worktreesDir: path.join(DATA_DIR, 'worktrees'),
      });
    }
    active.worktree = await realpath(active.worktree);
    setAttemptWorktree(attemptId, active.worktree);
    const baseHead = active.baseHead || run.base_sha || '';
    const progressBase = run.progress || {};
    updateAgentRun(run.id, {
      status: 'EXECUTING', phase: 'execute', branch: active.branch || run.branch, worktree: active.worktree,
      base_sha: baseHead, error: '', pid: 0, finished_at: '',
      started_at: run.started_at || nowIso(),
      progress_json: {
        ...progressBase, sessions: Math.max(1, Number(progressBase.sessions) || 0),
        resumed, resumed_at: progressBase.resumed_at,
        target: active.worktree, started_at: run.started_at || nowIso(),
      },
    });
    updateProjectTask(task.id, { status: 'IN_PROGRESS', branch: active.branch || run.branch });
    control.checkStop();
    const context = await buildAgentContext({ project, repoPath: repo.repo_path, task });
    sourceBefore = await inspectRepo(repo.repo_path);
    const { onLog, onProgress } = callbacks(runId, attemptId, active.worktree);
    const result = await executeWithHermes({
      discovery, model: run.requested_model, effort: run.requested_effort,
      context: context.text, task, plan: task.plan_md || run.result_md, worktree: active.worktree, baseHead,
      runId: run.id, onLog, onPid: (pid) => updateAgentRun(run.id, { pid }), attachments: visionAttachments, onProgress,
      initialSessions: Number(progressBase.sessions) || 0,
      initialHandoff: progressBase.checkpoint || null, control,
    });
    setAttemptActivity(attemptId, 'finalizing');
    const sourceAfter = await inspectRepo(repo.repo_path);
    if (sourceAfter.head !== sourceBefore.head || sourceAfter.dirty !== sourceBefore.dirty || sourceAfter.status !== sourceBefore.status) {
      throw Object.assign(new Error('AI изменил source-репозиторий за пределами разрешённого worktree. Результат не принят; source требует проверки владельцем.'), { code: 'SCOPE_VIOLATION' });
    }
    const afterAgent = await statusWorktree(active.worktree, baseHead);
    if (afterAgent.files.some((f) => /TEMPLATE-LOCK\.md/i.test(f.path))) {
      throw new Error('Защищённый TEMPLATE-LOCK.md изменён агентом. Изменение не принято; требуется отдельное решение владельца.');
    }
    const changedBeforeMemory = afterAgent.files;
    if (!changedBeforeMemory.length && afterAgent.head === baseHead) {
      throw new Error('Агент завершился, но не изменил ни одного файла. Задача не считается выполненной.');
    }
    await updateMemoryAfterTask({
      repoPath: active.worktree, project, task: { ...task, status: 'REVIEW' }, run: { ...run, ...active },
      changedFiles: changedBeforeMemory.map((f) => f.path), commitSha: '', summary: result.text.slice(0, 4000),
    });
    const committed = await commitWorktree(active.worktree, `studio: ${task.title}`, baseHead);
    const after = await statusWorktree(active.worktree, baseHead);
    updateAgentRun(run.id, {
      status: 'REVIEW', phase: 'review', pid: 0, result_md: result.text,
      effective_model: getAgentRun(run.id)?.effective_model || result.effectiveModel, changed_files_json: committed.changedFiles,
      commit_sha: committed.commitSha, usage_json: result.tokens || {}, finished_at: nowIso(), error: '',
      progress_json: {
        ...(getAgentRun(run.id)?.progress || {}), sessions: result.sessions || 1,
        checkpoint: result.checkpoint || null, meaningful: true,
        last_progress_at: nowIso(), target: active.worktree, branch: active.branch || run.branch,
      },
    });
    updateProjectTask(task.id, {
      status: 'REVIEW', result_md: result.text, branch: active.branch || run.branch,
      changed_files_json: committed.changedFiles, released_sha: committed.commitSha,
    });
    log('agent', `Изменения готовы в ${active.branch || run.branch}; commit ${committed.commitSha.slice(0, 12)}. Preview не опубликован.`);
    return { run: getAgentRun(run.id), task: getProjectTask(task.id), worktree: active, changedFiles: committed.changedFiles, diffStat: after.diffStat };
  } catch (err) {
    let finalError = err;
    if (sourceBefore && err.code !== 'UNCONFIRMED') {
      try {
        const sourceAfter = await inspectRepo(repo.repo_path);
        if (sourceAfter.head !== sourceBefore.head || sourceAfter.dirty !== sourceBefore.dirty || sourceAfter.status !== sourceBefore.status) {
          finalError = Object.assign(new Error('AI изменил source-репозиторий за пределами разрешённого worktree. Результат не принят; source требует проверки владельцем.'), { code: 'SCOPE_VIOLATION' });
        }
      } catch { /* preserve the original execution error */ }
    }
    let salvageFiles = [];
    if (active?.worktree && finalError.code !== 'UNCONFIRMED') {
      try { salvageFiles = (await statusWorktree(active.worktree, active.baseHead || run.base_sha || '')).files; } catch { /* keep original error */ }
    }
    const currentRun = getAgentRun(run.id);
    updateAgentRun(run.id, {
      status: errorStatus(finalError), pid: 0,
      error: finalError.message, branch: active?.branch || run.branch, worktree: active?.worktree || run.worktree,
      changed_files_json: salvageFiles, finished_at: nowIso(),
      progress_json: {
        ...(currentRun?.progress || {}), sessions: finalError.sessions || currentRun?.progress?.sessions || 0,
        lastError: finalError.message, lastErrorCode: finalError.code || 'ERROR',
        changedCount: salvageFiles.length, files: salvageFiles.map((f) => f.path),
        target: active?.worktree || run.worktree, branch: active?.branch || run.branch,
        checkpoint: finalError.checkpoint || currentRun?.progress?.checkpoint || null,
      },
    });
    updateProjectTask(task.id, { status: finalError.code === 'UNCONFIRMED' ? 'IN_PROGRESS' : 'APPROVED', branch: active?.branch || run.branch, changed_files_json: salvageFiles });
    throw finalError;
  }
}

const toolNames = {
  terminal: 'команду в терминале', read_file: 'чтение файла',
  write_file: 'запись файла', patch: 'изменение файла',
  execute_code: 'выполнение скрипта', vision_analyze: 'анализ изображения',
  browser_navigate: 'проверку страницы в браузере', browser_console: 'проверку в браузере',
  browser_click: 'действие в браузере', process_manage: 'проверку фонового процесса',
};

function toolResult(event) {
  try {
    const output = typeof event.output === 'string' ? JSON.parse(event.output) : event.output;
    if (event.is_error || output?.success === false || output?.is_error || output?.error ||
        (Number.isInteger(output?.exit_code) && output.exit_code !== 0)) return 'error';
    if ((output?.session_id && Number.isInteger(output?.pid)) || ['running', 'queued'].includes(output?.status)) return 'received';
    if (output?.success === true || output?.exit_code === 0 || output?.verified === true) return 'ok';
  } catch { /* the gateway's explicit error flag is still usable */ }
  return event.is_error ? 'error' : 'received';
}

function callbacks(runId, attemptId, worktree = '') {
  return {
    onLog(entry) {
      recordEvent(attemptId, 'technical', entry.message);
    },
    onProgress(progress) {
      const run = getAgentRun(runId);
      updateAgentRun(runId, { progress_json: { ...run.progress, ...progress, target: worktree || run.worktree } });
      recordEvent(attemptId, 'status', 'Сохранена контрольная точка. Проверяю возможность продолжения.');
    },
  };
}

function createControl(attempt, run, task, resumeSession) {
  const saved = new Map((run.progress?.planSteps || []).map((step) => [step.label, step]));
  let steps = attempt.phase === 'execute' ? approvedPlanSteps(task.plan_md || run.result_md).map((step) => {
    const previous = saved.get(step.label);
    return previous && ['done', 'attention', 'error'].includes(previous.state)
      ? { ...step, state: previous.state === 'done' ? 'attention' : previous.state,
        evidence: previous.state === 'done' ? 'Проверка прошла в прошлой попытке.' : previous.evidence } : step;
  }) : [];
  let changed = [];
  let sampled = 0;
  let sampling = false;
  async function sampleFiles(force = false) {
    if (attempt.phase !== 'execute' || sampling || (!force && Date.now() - sampled < 2500)) return;
    const current = getAgentRun(run.id);
    if (!current?.worktree) return;
    sampled = Date.now();
    sampling = true;
    try {
      const { files } = await statusWorktree(current.worktree, current.base_sha);
      changed = files.map((file) => file.path);
      setAttemptActivity(attempt.id, null, { metrics: { changedCount: changed.length } });
    } catch { /* retain the last verified count */ }
    finally { sampling = false; }
  }
  function applyObservation(observation) {
    if (!steps.length) return;
    const updated = updatePlanSteps(steps, observation, changed);
    if (updated.every((step, index) => step === steps[index])) return;
    steps = updated;
    const current = getAgentRun(run.id);
    updateAgentRun(run.id, { progress_json: { ...current.progress, planSteps: steps } });
  }
  if (steps.length) {
    updateAgentRun(run.id, { progress_json: { ...run.progress, planSteps: steps } });
  }
  const pendingTools = new Map();
  let activity;
  let lastSignal = 0;
  let sessionBaseline = null;
  let priorUsage = null;
  let lastMetrics = {};
  let lastPublicEvent = '';
  const transition = (next, message, kind = 'status') => {
    const changed = activity !== next;
    activity = next;
    const signal = Date.now() - lastSignal >= 3_000;
    if (signal) lastSignal = Date.now();
    if (changed || signal) setAttemptActivity(attempt.id, next, { signal, metrics: changed ? { activitySince: nowIso() } : {} });
    if (message && lastPublicEvent !== message) {
      recordEvent(attempt.id, kind, message);
      lastPublicEvent = message;
    }
  };
  const progress = () => {
    const current = getAgentRun(run.id);
    updateAgentRun(run.id, { progress_json: { ...current.progress, last_progress_at: nowIso() } });
  };
  return {
    resumeSession,
    checkStop() {
      if (!getAttempt(attempt.id)?.stop_requested_at) return;
      throw Object.assign(new Error('Остановлено до следующего запроса к агенту.'), { code: 'STOPPED' });
    },
    event(event) {
      if (event.type === 'session') {
        sessionBaseline = event.metrics || {};
        priorUsage = lastMetrics;
        pendingTools.clear();
        lastMetrics = {};
        void sampleFiles(true);
        setAttemptActivity(attempt.id, null, { signal: true, metrics: { sessionId: event.session_id, admissionId: null, settlementConfirmed: false } });
        if (event.model) updateAgentRun(run.id, { effective_model: event.model, effective_effort: event.effort || '' });
        transition('running', 'Hermes подключён к сохранённой задаче.');
      } else if (event.type === 'admission') {
        setAttemptActivity(attempt.id, null, { signal: true, metrics: { admissionId: event.admission_id } });
        if (!pendingTools.size && activity !== 'responding') transition('waiting_model', 'Ожидаю ответа AI-модели.');
      } else if (event.type === 'heartbeat' || event.type === 'settled') {
        const metrics = {};
        for (const key of ['calls', 'input', 'output', 'cache_read', 'cost']) {
          if (typeof event.metrics?.[key] === 'number') {
            metrics[key] = (priorUsage?.[key] || 0) + Math.max(0, event.metrics[key] - (sessionBaseline?.[key] || 0));
          }
        }
        if (event.metrics?.model && event.metrics.model !== getAgentRun(run.id).effective_model) {
          updateAgentRun(run.id, { effective_model: sanitizeDiagnostic(event.metrics.model, 120) });
        }
        if (event.type === 'settled') metrics.settlementConfirmed = event.confirmed === true;
        lastMetrics = { ...lastMetrics, ...metrics };
        void sampleFiles();
        setAttemptActivity(attempt.id, null, { signal: true, metrics });
      } else if (event.type === 'interrupt_ack') {
        recordEvent(attempt.id, 'status', 'Hermes принял команду. Ждём завершения действий.');
      } else if (event.type === 'tool_use' || event.type === 'tool_call') {
        const tool = String(event.name || event.tool || '');
        const command = tool === 'terminal' ? String(event.input?.command || '') : '';
        const test = /^browser_/.test(tool) || /(?:^|[;&]\s*)(?:(?:npm|pnpm|yarn) (?:run )?(?:test|lint|check|build)|(?:npx )?(?:pytest|tsc|playwright)|node --test)(?:[\s;&]|$)/i.test(command);
        const label = toolNames[tool] || 'инструмент';
        const callId = event.tool_call_id || tool;
        const observation = { tool, test, command, label, file: String(event.input?.path || event.input?.file || '') };
        pendingTools.set(callId, observation);
        applyObservation(observation);
        const filename = observation.file ? sanitizeDiagnostic(path.basename(observation.file), 100) : '';
        transition(test ? 'testing' : 'tool', test ? 'Запускаю проверку.'
          : filename && ['write_file', 'patch'].includes(tool) ? `Обновляю файл ${filename}.` : `Выполняю ${label}.`);
        sampleFiles();
      } else if (event.type === 'tool_result') {
        const tool = String(event.name || event.tool || '');
        const callId = event.tool_call_id || tool;
        const item = pendingTools.get(callId);
        pendingTools.delete(callId);
        const result = toolResult(event);
        if (item) void sampleFiles(true).then(() => {
          if (['EXECUTING', 'PLANNING'].includes(getAgentRun(run.id)?.status)) applyObservation({ ...item, result });
        });
        const msg = result === 'error' ? 'Инструмент сообщил об ошибке.'
          : item?.test && result === 'ok' ? 'Проверка завершилась успешно.'
          : item?.test ? 'Получен результат проверки.' : 'Получен результат инструмента.';
        recordEvent(attempt.id, 'action', msg);
        progress();
        transition(pendingTools.size ? ([...pendingTools.values()].some((tool) => tool.test) ? 'testing' : 'tool') : 'waiting_model',
          pendingTools.size ? '' : 'Ожидаю ответа AI-модели.');
        sampleFiles();
      } else if (event.type === 'text' && !pendingTools.size) {
        transition('responding', 'Получаю ответ модели.');
      } else if (event.type === 'activity' && event.activity === 'attention') {
        transition('attention', 'Hermes ожидает подтверждения действия.');
      } else if (event.type === 'activity' && event.activity === 'background_tools') {
        transition('tool', 'Жду завершения фонового инструмента этой сессии.');
      } else if (event.type === 'activity' && event.activity === 'unconfirmed') {
        transition('unconfirmed', 'Проверяю последнее состояние сессии Hermes.');
      }
    },
  };
}

async function main() {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const payload = JSON.parse(input);
  const attempt = getAttempt(payload.attemptId);
  if (!attempt || attempt.outcome) return;
  const run = getAgentRun(attempt.run_id);
  const task = getProjectTask(run.task_id);
  const log = (_step, message) => recordEvent(attempt.id, 'technical', message);
  const control = createControl(attempt, run, task, payload.resumeSession);
  setAttemptActivity(attempt.id, null, { metrics: { workerPid: process.pid } });
  const heartbeat = setInterval(() => {
    attemptHeartbeat(attempt.id);
    if (getAttempt(attempt.id).stop_requested_at) stopRun(run.id);
  }, 700);
  try {
    const args = { ...payload, run, task, runId: run.id, project: getProject(run.project_id), log, control };
    if (attempt.phase === 'plan') await runPlanJob(args);
    else await runExecutionJob(args);
    finishAttempt(attempt.id, 'done', { receiptTokens: getAgentRun(run.id)?.usage });
  } catch (error) {
    const status = errorStatus(error);
    if (getAgentRun(run.id)?.status !== status) {
      updateAgentRun(run.id, { status, pid: 0, error: error.message, finished_at: nowIso() });
    }
    finishAttempt(attempt.id, status === 'STOPPED' ? 'stopped' : status === 'UNCONFIRMED' ? 'unknown' : 'error',
      { error: error.message, confirmed: status !== 'UNCONFIRMED', receiptTokens: error.tokens });
  } finally {
    clearInterval(heartbeat);
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
