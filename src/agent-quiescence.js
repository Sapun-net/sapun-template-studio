// Positive evidence that no AI agent can still be writing to a worktree.
// A status such as ERROR, an empty PID or an old timestamp is never evidence.
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);
const SESSION_ID = /\blocal-[0-9a-f]{16,}\b/g;

export function pidAlive(pid) {
  const value = Number(pid);
  if (!Number.isInteger(value) || value <= 1) return false;
  try { process.kill(value, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}

/** The Studio worker is a detached `agent-worker.js` process; a recycled PID is not proof of life. */
export async function workerAlive(attempt) {
  const pid = Number(attempt?.metrics?.workerPid);
  if (!pidAlive(pid)) return false;
  try {
    const { stdout } = await execFileP('ps', ['-p', String(pid), '-o', 'command='], { timeout: 5000 });
    return /agent-worker\.js/.test(stdout);
  } catch { return false; }
}

/**
 * Processes whose working directory is inside `worktree`.
 * `{ error }` means the scan itself failed, which must be treated as "unknown", not "clear".
 */
export async function worktreeProcesses(worktree) {
  const root = path.resolve(String(worktree || ''));
  if (!worktree || root === path.parse(root).root) return { error: 'Рабочая копия не определена.', processes: [] };
  try {
    // lsof exits 1 when it lists nothing (or could not read a foreign process); stdout is still valid.
    const stdout = await execFileP('lsof', ['-w', '-F', 'pcn', '-d', 'cwd'], { timeout: 20_000, maxBuffer: 16 * 1024 * 1024 })
      .then((result) => result.stdout, (error) => {
        if (error.code === 1) return error.stdout || '';
        throw error;
      });
    const found = [];
    let current = null;
    for (const line of stdout.split('\n')) {
      if (line[0] === 'p') current = { pid: Number(line.slice(1)), command: '' };
      else if (line[0] === 'c' && current) current.command = line.slice(1);
      else if (line[0] === 'n' && current) {
        const cwd = line.slice(1);
        if (current.pid !== process.pid && (cwd === root || cwd.startsWith(root + path.sep))) found.push({ ...current });
      }
    }
    return { processes: found };
  } catch (error) {
    return { error: `Не удалось проверить процессы рабочей копии: ${error.message.split('\n')[0]}`, processes: [] };
  }
}

export function legacySessionIds(run) {
  const text = (run.log || []).map((entry) => entry?.message || '').join('\n');
  return [...new Set(text.match(SESSION_ID) || [])];
}

/** Reads Hermes' own session ledger (read-only). A session with `ended_at` has terminated. */
export function hermesSessionsEnded(ids, home = process.env.HERMES_HOME || path.join(os.homedir(), '.hermes')) {
  if (!ids.length) return { ok: false, reason: 'В журнале запуска нет идентификаторов сессий Hermes.' };
  let db;
  try {
    db = new DatabaseSync(path.join(home, 'state.db'), { readOnly: true });
    const open = [];
    const missing = [];
    for (const id of ids) {
      const row = db.prepare('SELECT ended_at FROM sessions WHERE id = ?').get(id);
      if (!row) missing.push(id);
      else if (row.ended_at === null || row.ended_at === undefined) open.push(id);
    }
    if (open.length) return { ok: false, reason: `Сессия Hermes ещё не завершена: ${open[0]}.`, open };
    if (missing.length) return { ok: false, reason: 'Сессия из журнала не найдена в учёте Hermes.', missing };
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: `Учёт сессий Hermes недоступен: ${error.message.split('\n')[0]}` };
  } finally {
    try { db?.close(); } catch { /* read-only handle */ }
  }
}

/** Full evidence check for a legacy run that has no attempt rows. */
export async function verifyLegacyQuiescent(run) {
  const evidence = [];
  if (pidAlive(run.pid)) return { ok: false, reason: `Процесс запуска (PID ${run.pid}) ещё работает.` };
  const sessions = hermesSessionsEnded(legacySessionIds(run));
  if (!sessions.ok) return { ok: false, reason: sessions.reason, noSessionEvidence: !legacySessionIds(run).length };
  evidence.push('Все сессии Hermes из журнала завершены.');
  const scan = await worktreeProcesses(run.worktree);
  if (scan.error) return { ok: false, reason: scan.error };
  if (scan.processes.length) {
    return { ok: false, reason: `В рабочей копии есть живые процессы: ${scan.processes.map((p) => `${p.command} (${p.pid})`).join(', ')}.` };
  }
  evidence.push('Процессов в рабочей копии нет.');
  return { ok: true, evidence, sessionIds: legacySessionIds(run) };
}
