import { getAgentRun, getDb, getProjectTask, updateAgentRun, updateProjectTask } from './db.js';
import { id, nowIso } from './util.js';

export const ACTIVE_RUN = ['PLANNING', 'EXECUTING', 'STOPPING', 'UNCONFIRMED'];
export const WORKER_TIMEOUT_MS = Number(process.env.STUDIO_WORKER_TIMEOUT_MS) || 15_000;
const AGENT_TIMEOUT_MS = 25_000;

function hydrateAttempt(row) {
  if (!row) return null;
  const { metrics_json, ...attempt } = row;
  return { ...attempt, metrics: JSON.parse(metrics_json) };
}

export function getAttempt(attemptId) {
  return hydrateAttempt(getDb().prepare('SELECT * FROM agent_attempts WHERE id = ?').get(attemptId));
}

export function reserveAttempt(run, { phase, resume = false, expected, worktree = '' }) {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = getAgentRun(run.id);
    const task = getProjectTask(run.task_id);
    if (!current || !expected.includes(current.status) || (phase === 'execute' && task?.status !== 'APPROVED')) {
      throw new Error('Состояние задачи изменилось. Обновите карточку запуска.');
    }
    if (resume) {
      // Resuming needs positive proof that the previous agent is gone. A status
      // of ERROR/STOPPED, an empty PID or an old timestamp is not proof.
      const evidence = ownershipEvidence(run.id);
      if (!evidence.ok) throw Object.assign(new Error(evidence.reason), { code: evidence.code });
    }
    const competing = db.prepare(`SELECT id FROM agent_runs WHERE project_id = ? AND id != ?
      AND (task_id = ? OR ? = 'plan' OR (? != '' AND worktree = ?))
      AND status IN ('PLANNING', 'EXECUTING', 'STOPPING', 'UNCONFIRMED') LIMIT 1`)
      .get(run.project_id, run.id, run.task_id, phase, worktree, worktree);
    if (competing) throw new Error('Другая попытка этого проекта ещё владеет рабочей копией.');
    const attemptId = id('attempt');
    const at = nowIso();
    db.prepare(`INSERT INTO agent_attempts (id,run_id,project_id,task_id,worktree_key,phase,activity,started_at,worker_seen_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(attemptId, run.id, run.project_id, run.task_id, worktree, phase, resume ? 'restoring' : 'preparing', at, at);
    updateAgentRun(run.id, {
      status: phase === 'plan' ? 'PLANNING' : 'EXECUTING', phase, error: '', finished_at: '',
      started_at: phase === 'plan' ? at : (current.started_at || at), pid: 0, effective_model: '', effective_effort: '',
      usage_json: {}, progress_json: { ...current.progress, lastError: '', lastErrorCode: '', last_progress_at: '',
        resumed: resume, resumed_at: resume ? at : '' },
    });
    if (phase === 'plan') updateProjectTask(run.task_id, { status: 'NEW', agent_run_id: run.id });
    recordEvent(attemptId, 'status', resume ? 'Восстанавливаю сохранённые изменения и утверждённый план.' : 'Готовлю рабочую копию.');
    db.exec('COMMIT');
    return attemptId;
  } catch (error) {
    db.exec('ROLLBACK');
    if (/UNIQUE constraint failed: agent_attempts\.(task_id|worktree_key)/.test(error.message)) {
      throw new Error('Предыдущая попытка ещё выполняется или её остановка не подтверждена.');
    }
    throw error;
  }
}

const SETTLED_OUTCOMES = ['done', 'stopped', 'error'];

/**
 * Database-only part of the quiescence proof: the newest attempt must have
 * released ownership with a settled outcome. Runs without any attempt row were
 * created before attempt tracking and need an explicit, evidence-backed adoption.
 */
export function ownershipEvidence(runId) {
  const last = getDb().prepare('SELECT * FROM agent_attempts WHERE run_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1').get(runId);
  if (!last) {
    return { ok: false, code: 'LEGACY_UNVERIFIED',
      reason: 'Этот запуск создан до учёта попыток. Studio не может доказать, что прежняя сессия агента завершена. Сначала выполните проверку предыдущего запуска.' };
  }
  if (!last.ownership_released || !SETTLED_OUTCOMES.includes(last.outcome)) {
    return { ok: false, code: 'OWNERSHIP_UNCONFIRMED',
      reason: 'Предыдущая попытка ещё выполняется или её завершение не подтверждено.' };
  }
  return { ok: true };
}

/**
 * Atomically converts an attempt whose Studio worker stopped reporting into
 * "unknown", so that exactly one recovery can inspect it. Returns false when the
 * worker is still reporting or the attempt already has an outcome.
 */
export function claimStaleAttempt(attemptId, { force = false } = {}) {
  const db = getDb();
  const threshold = new Date(Date.now() - (force ? 0 : WORKER_TIMEOUT_MS)).toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const changed = db.prepare(`UPDATE agent_attempts SET outcome = 'unknown', error = ?
      WHERE id = ? AND outcome = '' AND worker_seen_at < ?`)
      .run('Исполнитель Studio перестал сообщать о работе. Состояние агента не подтверждено.', attemptId, threshold).changes;
    if (changed) {
      const attempt = db.prepare('SELECT run_id FROM agent_attempts WHERE id = ?').get(attemptId);
      db.prepare(`UPDATE agent_runs SET status = 'UNCONFIRMED', updated_at = ? WHERE id = ?`).run(nowIso(), attempt.run_id);
      recordEvent(attemptId, 'status', 'Исполнитель Studio недоступен. Проверяю сессию Hermes по сохранённым идентификаторам.');
    }
    db.exec('COMMIT');
    return changed > 0;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

/** Records a verified legacy run as a settled attempt so that resume has a ledger entry. */
export function adoptLegacyAttempt(run, { outcome = 'error', evidence = [], sessionIds = [], source = 'legacy-verified' }) {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    if (db.prepare('SELECT 1 FROM agent_attempts WHERE run_id = ?').get(run.id)) { db.exec('ROLLBACK'); return null; }
    const attemptId = id('attempt');
    const at = nowIso();
    db.prepare(`INSERT INTO agent_attempts (id,run_id,project_id,task_id,worktree_key,phase,activity,started_at,worker_seen_at,
      finished_at,ownership_released,outcome,error,metrics_json) VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?,?)`)
      .run(attemptId, run.id, run.project_id, run.task_id, '', 'execute', 'adopted', run.started_at || run.created_at || at, at, at,
        outcome, run.error || '', JSON.stringify({ adopted: true, source, sessionIds, evidence, settlementConfirmed: source === 'legacy-verified' }));
    recordEvent(attemptId, 'status', source === 'legacy-verified'
      ? `Предыдущий запуск проверен: ${evidence.join(' ')}`
      : 'Владелец подтвердил, что предыдущий запуск не работает. Studio проверила процессы рабочей копии.');
    db.exec('COMMIT');
    return attemptId;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

/** Closes an attempt whose state cannot be read back, after an owner-confirmed manual check. */
export function releaseAttemptManually(attemptId, note) {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const changed = db.prepare(`UPDATE agent_attempts SET outcome = 'error', error = ?, finished_at = ?, ownership_released = 1,
      metrics_json = json_patch(metrics_json, ?) WHERE id = ? AND outcome = 'unknown' AND ownership_released = 0`)
      .run(note, nowIso(), JSON.stringify({ manualRelease: true }), attemptId).changes;
    if (changed) recordEvent(attemptId, 'status', note);
    db.exec('COMMIT');
    return changed > 0;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

export function setAttemptWorktree(attemptId, worktree) {
  getDb().prepare('UPDATE agent_attempts SET worktree_key = ? WHERE id = ?').run(worktree, attemptId);
}

export function recordEvent(attemptId, kind, message) {
  getDb().prepare('INSERT INTO agent_events (attempt_id,at,kind,message) VALUES (?,?,?,?)')
    .run(attemptId, nowIso(), kind, message);
}

export function readEvents(attemptId, after = 0, { limit = 200, history = false } = {}) {
  const db = getDb();
  if (after > 0 || history) return db.prepare('SELECT * FROM agent_events WHERE attempt_id = ? AND seq > ? ORDER BY seq LIMIT ?')
    .all(attemptId, after, limit);
  return db.prepare('SELECT * FROM agent_events WHERE attempt_id = ? ORDER BY seq DESC LIMIT ?')
    .all(attemptId, limit).reverse();
}

export function attemptHeartbeat(attemptId) {
  getDb().prepare('UPDATE agent_attempts SET worker_seen_at = ? WHERE id = ?').run(nowIso(), attemptId);
}

export function setAttemptActivity(attemptId, activity, { signal = false, metrics = {} } = {}) {
  const db = getDb();
  db.prepare(`UPDATE agent_attempts SET activity = COALESCE(?,activity),
    agent_seen_at = COALESCE(?,agent_seen_at), metrics_json = json_patch(metrics_json, ?) WHERE id = ?`)
    .run(activity || null, signal ? nowIso() : null, JSON.stringify(metrics), attemptId);
}

export function requestAttemptStop(attemptId) {
  const db = getDb();
  const changed = db.prepare(`UPDATE agent_attempts SET stop_requested_at = ?
    WHERE id = ? AND stop_requested_at = '' AND outcome = ''`).run(nowIso(), attemptId).changes;
  if (changed) recordEvent(attemptId, 'status', 'Запрошено прерывание. Ждём подтверждения Hermes.');
  return getAttempt(attemptId);
}

export function finishAttempt(attemptId, outcome, { error = '', confirmed = true, receiptTokens = null } = {}) {
  if (receiptTokens && typeof receiptTokens === 'object') {
    setAttemptActivity(attemptId, null, { metrics: { receipt: {
      input: Number(receiptTokens.input) || 0, output: Number(receiptTokens.output) || 0,
      total: Number(receiptTokens.total) || (Number(receiptTokens.input) || 0) + (Number(receiptTokens.output) || 0),
    } } });
  }
  recordEvent(attemptId, 'status', {
    done: 'Работа завершена.', stopped: 'Остановка подтверждена. Изменения сохранены.',
    unknown: 'Состояние агента не подтверждено.', error: 'Попытка завершилась с ошибкой.',
  }[outcome]);
  getDb().prepare(`UPDATE agent_attempts SET outcome = ?, error = ?, finished_at = ?, ownership_released = ?
    WHERE id = ?`).run(outcome, error, nowIso(), confirmed ? 1 : 0, attemptId);
}

const num = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);

/**
 * Confirmed spend of one attempt. Live session counters can lag behind the
 * terminal receipt, so the larger confirmed figure wins; a zero with no calls
 * and no receipt is "no confirmed data", never a number.
 */
export function attemptUsage(attempt) {
  const m = attempt?.metrics || {};
  const live = num(m.input) !== null || num(m.output) !== null ? (num(m.input) || 0) + (num(m.output) || 0) : null;
  const receipt = num(m.receipt?.total);
  const candidates = [['receipt', receipt], ['session', live]].filter(([, value]) => value !== null && value > 0);
  if (!candidates.length) return { tokens: null, calls: num(m.calls) || null, cost: num(m.cost), source: '' };
  const [source, tokens] = candidates.sort((a, b) => b[1] - a[1])[0];
  return { tokens, calls: num(m.calls) || null, cost: num(m.cost), source };
}

/** Per-attempt and whole-task totals; every attempt is counted once. */
export function runUsage(run, attempts) {
  const per = attempts.map((attempt) => ({ id: attempt.id, ...attemptUsage(attempt) }));
  const known = per.filter((item) => item.tokens !== null);
  let task = known.length ? { tokens: known.reduce((sum, item) => sum + item.tokens, 0), source: 'attempts' } : { tokens: null, source: '' };
  // Runs created before attempt tracking only have the run-level receipt.
  if (!attempts.length && num(run.usage?.total) > 0) task = { tokens: run.usage.total, source: 'legacy' };
  const costs = per.filter((item) => item.cost !== null && item.cost > 0);
  return {
    attempt: per[0] || null,
    task: { ...task, confirmedAttempts: known.length, attempts: attempts.length,
      partial: known.length > 0 && known.length < attempts.length,
      cost: costs.length && costs.length === known.length ? costs.reduce((sum, item) => sum + item.cost, 0) : null },
  };
}

function recoveryOf(run, attempts, active) {
  const attempt = attempts[0];
  const age = (value) => Date.now() - Date.parse(value);
  const execute = String(run.phase || '').toLowerCase() === 'execute';
  const settledStatus = ['ERROR', 'STOPPED'].includes(run.status);
  if (!attempt) {
    const legacy = settledStatus && execute;
    return { state: legacy ? 'legacy_unverified' : 'none', canResume: false, canReconcile: legacy, canManualRelease: legacy,
      reason: legacy ? ownershipEvidence(run.id).reason : '' };
  }
  const hasIds = Boolean(attempt.metrics?.sessionId && attempt.metrics?.admissionId);
  const workerLost = !attempt.outcome && age(attempt.worker_seen_at) > WORKER_TIMEOUT_MS;
  if (attempt.outcome === 'unknown' || workerLost) {
    return { state: workerLost ? 'worker_lost' : 'unconfirmed', canResume: false, canReconcile: hasIds, canManualRelease: !hasIds,
      reason: hasIds ? 'Исполнитель или связь с Hermes потеряны. Проверьте состояние сессии: продолжение откроется только после подтверждения её завершения.'
        : 'Для этой попытки нет идентификаторов сессии Hermes. Studio не может подтвердить, что агент остановлен, поэтому новый запуск заблокирован.' };
  }
  if (active) return { state: 'active', canResume: false, canReconcile: false, canManualRelease: false, reason: 'Агент работает.' };
  const proven = ownershipEvidence(run.id);
  return { state: proven.ok ? 'ready' : 'unconfirmed', canResume: proven.ok && settledStatus && execute,
    canReconcile: false, canManualRelease: false, reason: proven.ok ? '' : proven.reason };
}

export function runView(run, { events = true } = {}) {
  const attempts = getDb().prepare('SELECT * FROM agent_attempts WHERE run_id = ? ORDER BY started_at DESC, rowid DESC')
    .all(run.id).map(hydrateAttempt);
  const attempt = attempts[0];
  const active = ACTIVE_RUN.includes(run.status) || Boolean(attempt && !attempt.ownership_released);
  const age = (value) => Date.now() - Date.parse(value);
  const connection = !active ? '' : !attempt || attempt.outcome === 'unknown' || attempt.activity === 'unconfirmed' ||
    (attempt.stop_requested_at && age(attempt.stop_requested_at) > 30_000) ||
    age(attempt.worker_seen_at) > WORKER_TIMEOUT_MS ||
    age(attempt.agent_seen_at || attempt.started_at) > AGENT_TIMEOUT_MS ? 'unconfirmed' : 'live';
  const activity = !active ? null : connection === 'unconfirmed' ? 'unconfirmed'
    : attempt.stop_requested_at && attempt.activity !== 'finalizing' ? 'stopping' : attempt.activity;
  return { ...run, activity, active, connection, attempt, attempts, usage_view: runUsage(run, attempts),
    recovery: recoveryOf(run, attempts, active && connection === 'live'),
    events: attempt && events ? readEvents(attempt.id) : [] };
}
