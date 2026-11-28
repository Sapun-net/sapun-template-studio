import { getAgentRun, getDb, getProjectTask, updateAgentRun, updateProjectTask } from './db.js';
import { id, nowIso } from './util.js';

export const ACTIVE_RUN = ['PLANNING', 'EXECUTING', 'STOPPING', 'UNCONFIRMED'];
const WORKER_TIMEOUT_MS = 15_000;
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

export function finishAttempt(attemptId, outcome, { error = '', confirmed = true } = {}) {
  recordEvent(attemptId, 'status', {
    done: 'Работа завершена.', stopped: 'Остановка подтверждена. Изменения сохранены.',
    unknown: 'Состояние агента не подтверждено.', error: 'Попытка завершилась с ошибкой.',
  }[outcome]);
  getDb().prepare(`UPDATE agent_attempts SET outcome = ?, error = ?, finished_at = ?, ownership_released = ?
    WHERE id = ?`).run(outcome, error, nowIso(), confirmed ? 1 : 0, attemptId);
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
  return { ...run, activity, active, connection, attempt, attempts, events: attempt && events ? readEvents(attempt.id) : [] };
}
