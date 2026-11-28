import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { execFileP, ensureDir, nowIso } from './util.js';
import { readRepoState } from './project-memory.js';

const CACHE_TTL_MS = 10 * 60 * 1000;
const cache = new Map();
const processes = new Map();

function redact(value) {
  return String(value ?? '')
    .replace(/(sk-[A-Za-z0-9_-]{8,})/g, '[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
    .replace(/(api[_-]?key[=:]\s*)[^\s,;]+/gi, '$1[REDACTED]');
}

function readDotEnvKey(name) {
  const home = process.env.HERMES_HOME || path.join(os.homedir(), '.hermes');
  const file = path.join(home, '.env');
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      if (!line.trim().startsWith(`${name}=`)) continue;
      return line.slice(line.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '');
    }
  } catch { /* key may be in the environment only */ }
  return process.env[name] || '';
}

async function which(binary) {
  try {
    const { stdout } = await execFileP('which', [binary], { timeout: 5000 });
    return stdout.trim().split('\n')[0] || '';
  } catch { return ''; }
}

async function commandVersion(binary, args = ['--version']) {
  if (!binary) return '';
  try {
    const { stdout } = await execFileP(binary, args, { timeout: 10000, maxBuffer: 1024 * 1024 });
    return redact(stdout.trim().split('\n')[0] || '');
  } catch { return ''; }
}

async function fetchDeepSeekModels(key) {
  if (!key) throw new Error('DEEPSEEK_API_KEY не найден в ~/.hermes/.env; авторизация DeepSeek недоступна');
  const res = await fetch('https://api.deepseek.com/models', {
    headers: { authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(12000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`DeepSeek /models: HTTP ${res.status}${text ? ` ${redact(text.slice(0, 200))}` : ''}`);
  const data = JSON.parse(text);
  const models = (data.data || []).map((m) => {
    const levels = Array.isArray(m.effort?.supported_levels) ? m.effort.supported_levels.map(String) : [];
    return {
      id: String(m.id || ''),
      label: String(m.name || m.id || ''),
      efforts: levels,
      default_effort: String(m.effort?.default_level || levels[0] || ''),
      context_window: Number(m.context_window) || 0,
      modalities: Array.isArray(m.input_modalities) ? m.input_modalities : [],
    };
  }).filter((m) => m.id);
  return { models, fetched_at: nowIso() };
}

export async function discoverHermes({ refresh = false } = {}) {
  const cached = cache.get('hermes');
  if (!refresh && cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;
  const binary = process.env.HERMES_BIN || await which('hermes') || '';
  const version = await commandVersion(binary);
  if (!binary || !version) {
    const value = {
      id: 'hermes', label: 'Hermes', connected: false, version: '', executable: '',
      provider: 'deepseek', models: [], efforts: {}, error: 'Hermes CLI не найден в PATH',
      checked_at: nowIso(),
    };
    cache.set('hermes', { at: Date.now(), value });
    return value;
  }
  let current = {};
  try {
    const { stdout } = await execFileP(binary, ['config', 'get', 'model', '--json'], { timeout: 10000 });
    current = JSON.parse(stdout);
  } catch { /* current route is not required for discovery */ }
  const key = readDotEnvKey('DEEPSEEK_API_KEY');
  try {
    const discovery = await fetchDeepSeekModels(key);
    const efforts = {};
    for (const m of discovery.models) efforts[m.id] = m.efforts;
    const value = {
      id: 'hermes', label: 'Hermes', connected: true, version,
      executable: binary, provider: 'deepseek',
      current_provider: current.provider || '', current_model: current.default || '',
      models: discovery.models, efforts, fetched_at: discovery.fetched_at,
      auth: 'DeepSeek API key найден; модели получены из /models',
      error: '',
    };
    cache.set('hermes', { at: Date.now(), value });
    return value;
  } catch (err) {
    const value = {
      id: 'hermes', label: 'Hermes', connected: false, version,
      executable: binary, provider: 'deepseek', current_provider: current.provider || '',
      current_model: current.default || '', models: [], efforts: {},
      auth: 'DeepSeek API key найден, но модели недоступны', error: redact(err.message), checked_at: nowIso(),
    };
    cache.set('hermes', { at: Date.now(), value });
    return value;
  }
}

async function discoverCli(id, label, binaryName) {
  const binary = await which(binaryName);
  const version = await commandVersion(binary);
  return {
    id, label, connected: Boolean(binary && version), version,
    executable: binary || '', provider: id, models: [], efforts: {},
    error: binary ? 'Адаптер запуска ещё не реализован; доступен Hermes + DeepSeek' : `${label} CLI не найден`,
    adapter_ready: false, checked_at: nowIso(),
  };
}

export async function discoverRunners({ refresh = false } = {}) {
  return Promise.all([
    discoverHermes({ refresh }),
    discoverCli('codex', 'Codex CLI', 'codex'),
    discoverCli('claude', 'Claude Code', 'claude'),
  ]);
}

export function modelsFor(discovery, modelId) {
  return (discovery?.models || []).find((m) => m.id === modelId) || null;
}

export function validateSelection(discovery, { model, effort }) {
  if (!discovery?.connected) throw new Error(discovery?.error || 'Hermes не подключён');
  const selected = modelsFor(discovery, model);
  if (!selected) throw new Error(`Модель «${model}» не найдена в реальном каталоге DeepSeek. Обновите каталог и выберите модель.`);
  const supported = selected.efforts || [];
  if (!effort || !supported.includes(effort)) {
    throw new Error(`Усилие «${effort || 'не выбрано'}» не поддерживается моделью ${model}. Доступно: ${supported.join(', ') || 'ничего'}.`);
  }
  return selected;
}

function cleanEnv() {
  const env = {
    PATH: process.env.PATH || '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin',
    HOME: process.env.HOME || os.homedir(),
    TMPDIR: process.env.TMPDIR || os.tmpdir(),
    LANG: process.env.LANG || 'en_US.UTF-8',
    LC_ALL: process.env.LC_ALL || 'en_US.UTF-8',
    HERMES_HOME: process.env.HERMES_HOME || path.join(os.homedir(), '.hermes'),
    NO_COLOR: '1',
  };
  // DEEPSEEK_API_KEY is read by Hermes from ~/.hermes/.env. Do not copy
  // unrelated production credentials into the child process.
  return env;
}

function parseStreamEvent(line, onEvent) {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const event = JSON.parse(trimmed);
    onEvent(event);
  } catch {
    onEvent({ type: 'log', text: redact(trimmed) });
  }
}

async function runHermesProcess({ binary, prompt, cwd, model, effort, maxTurns, runId, onLog, onPid }) {
  const tempDir = ensureDir(path.join(os.homedir(), '.hermes', 'cache', 'sapun-agent-prompts'));
  const promptFile = path.join(tempDir, `${runId}-${Date.now()}.txt`);
  await fsp.writeFile(promptFile, prompt, 'utf8');
  const args = [
    'chat', '--query-file', promptFile, '--oneshot', '--quiet', '--format', 'stream-json',
    '--model', model, '--provider', 'deepseek', '--reasoning', effort,
    '--max-turns', String(maxTurns), '--in', cwd, '--source', 'tool',
  ];
  const child = spawn(binary, args, {
    cwd, env: cleanEnv(), detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const state = { child, pid: child.pid, text: '', result: null, error: '', stopped: false, log: [] };
  processes.set(runId, state);
  onPid?.(child.pid);
  const push = (text) => {
    const msg = redact(String(text || '').trim());
    if (!msg) return;
    const entry = { at: nowIso(), message: msg.slice(0, 8000) };
    state.log.push(entry);
    if (state.log.length > 500) state.log.splice(0, state.log.length - 500);
    onLog?.(entry);
  };
  child.stdout.on('data', (buf) => {
    for (const line of buf.toString().split(/\r?\n/)) {
      parseStreamEvent(line, (event) => {
        if (event.type === 'text' && event.text) {
          state.text += event.text;
        } else if (event.type === 'result') {
          state.result = event.text || state.text;
          if (event.model) state.effectiveModel = event.model;
          if (event.tokens) state.tokens = event.tokens;
        } else if (event.type === 'system' && event.subtype === 'init') {
          state.effectiveModel = event.model || model;
          push(`runner: ${event.model || model}`);
        } else if (event.type === 'tool' || event.type === 'tool_call' || event.type === 'tool_result') {
          push(`[${event.type}] ${event.name || event.tool || ''} ${event.text || event.output || ''}`.trim());
        }
      });
    }
  });
  child.stderr.on('data', (buf) => {
    for (const line of buf.toString().split(/\r?\n/)) if (line.trim()) push(line);
  });
  const timer = setTimeout(() => {
    state.stopped = true;
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ }
    push('Таймаут выполнения; процесс остановлен');
  }, maxTurns >= 20 ? 20 * 60 * 1000 : 8 * 60 * 1000);
  const exit = await new Promise((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
    child.on('error', (err) => resolve({ code: null, signal: err.message }));
  });
  clearTimeout(timer);
  processes.delete(runId);
  try { await fsp.rm(promptFile, { force: true }); } catch { /* temp cleanup */ }
  if (state.stopped || exit.signal === 'SIGTERM') throw Object.assign(new Error('Выполнение остановлено'), { code: 'STOPPED', log: state.log });
  if (exit.code !== 0) throw Object.assign(new Error(`Hermes завершился с кодом ${exit.code ?? exit.signal}. ${state.error || 'Смотрите журнал.'}`), { log: state.log });
  return {
    text: (state.result || state.text || '').trim(),
    log: state.log,
    effectiveModel: state.effectiveModel || model,
    tokens: state.tokens || null,
    pid: state.pid,
  };
}

export async function planWithHermes({ discovery, model, effort, context, task, repoPath, planDir = '', runId, onLog, onPid }) {
  const selected = validateSelection(discovery, { model, effort });
  const cwd = planDir || repoPath;
  const sourceBefore = await readRepoState(repoPath);
  if (sourceBefore.error) throw new Error(sourceBefore.error);
  const before = await readRepoState(cwd);
  if (before.error) throw new Error(before.error);
  const prompt = `${context}\n\n# OWNER TASK\n${task ? `${task.title}\n${task.description}` : 'Задача не указана.'}\n\n# MODE: PLAN ONLY\nYou are preparing an implementation plan, not editing code. This run is in an isolated snapshot at ${cwd}. Do not modify any file, do not commit, do not push, do not deploy. Inspect only if necessary. Return a concise plan in Russian with these headings:\n1. Цель и границы\n2. Файлы и изменения\n3. Риски и Template Lock\n4. Проверка и acceptance\n5. Что НЕ будет изменено\nEnd with the exact line: PLAN_ONLY\n`;
  const result = await runHermesProcess({
    binary: discovery.executable, prompt, cwd, model: selected.id, effort,
    maxTurns: 8, runId, onLog, onPid,
  });
  const after = await readRepoState(cwd);
  const sourceAfter = await readRepoState(repoPath);
  if (sourceAfter.head !== sourceBefore.head || sourceAfter.dirty !== sourceBefore.dirty || sourceAfter.status !== sourceBefore.status) {
    throw new Error('PLAN ONLY был остановлен: исходный репозиторий изменился во время планирования. Изменения не утверждены.');
  }
  if (after.head !== before.head || after.dirty !== before.dirty || after.status !== before.status) {
    throw new Error('План был отклонён: Hermes изменил изолированный snapshot во время режима PLAN ONLY. Изменения не утверждены.');
  }
  if (!/PLAN_ONLY/i.test(result.text)) throw new Error('Hermes не вернул явный план (PLAN_ONLY). План не сохранён.');
  return result;
}

export async function executeWithHermes({ discovery, model, effort, context, task, plan, worktree, runId, onLog, onPid }) {
  const selected = validateSelection(discovery, { model, effort });
  const prompt = `${context}\n\n# OWNER TASK\n${task ? `${task.title}\n${task.description}` : ''}\n\n# APPROVED PLAN\n${plan}\n\n# MODE: EXECUTE APPROVED PLAN ONLY\nРаботай только в текущем worktree (${worktree}). Реализуй ровно утверждённый план. Не меняй защищённую композицию Template Lock без отдельного решения владельца. Не делай commit, push, merge, deploy и не запускай production-команды. Не изменяй файлы за пределами worktree. Верни краткий отчёт: что изменено, какие файлы, как проверено, остаточные риски.`;
  return runHermesProcess({
    binary: discovery.executable, prompt, cwd: worktree, model: selected.id, effort,
    maxTurns: 24, runId, onLog, onPid,
  });
}

export function stopRun(runId) {
  const state = processes.get(runId);
  if (!state) return false;
  state.stopped = true;
  try { process.kill(-state.child.pid, 'SIGTERM'); } catch { /* already gone */ }
  setTimeout(() => {
    try { process.kill(-state.child.pid, 'SIGKILL'); } catch { /* already gone */ }
  }, 3000).unref();
  return true;
}

export function isRunAlive(runId) {
  return processes.has(runId);
}

export function resetCapabilityCache() {
  cache.clear();
}
