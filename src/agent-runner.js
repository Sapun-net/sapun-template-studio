import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { execFileP, ensureDir, nowIso } from './util.js';
import { readRepoState } from './project-memory.js';
import { Utf8LineBuffer, parseJsonLine, classifyHermesFailure, diagnosticSummary, sanitizeDiagnostic, isResumableFailure } from './hermes-stream.js';
import { worktreeFingerprint, worktreeProgressSummary } from './worktree.js';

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
    const modalities = Array.isArray(m.input_modalities) ? m.input_modalities.map(String) : [];
    return {
      id: String(m.id || ''),
      label: String(m.name || m.id || ''),
      efforts: levels,
      default_effort: String(m.effort?.default_level || levels[0] || ''),
      context_window: Number(m.context_window) || 0,
      modalities,
      supports_vision: modalities.some((modality) => /^(image|vision)$/i.test(modality)),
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

export function validateVisionSelection(discovery, { model, attachmentCount = 0 }) {
  const selected = modelsFor(discovery, model);
  if (!selected) throw new Error(`Модель «${model}» не найдена в реальном каталоге DeepSeek.`);
  if (attachmentCount > 0 && !selected.supports_vision) {
    throw new Error(`Модель ${model} не поддерживает изображения. Для плана со скриншотами выберите vision-модель DeepSeek-V4.1-Flash; Studio не имитирует визуальный анализ.`);
  }
  return selected;
}

function attachmentPrompt(attachments = []) {
  if (!attachments.length) return '';
  const lines = attachments.map((a, index) => {
    const comment = String(a.comment || '').trim() || 'без подписи';
    return `${index + 1}. id=${a.id}; file=${a.path}; name=${a.name}; comment=${comment}`;
  });
  return `# ATTACHED SCREENSHOTS\nВладелец прикрепил ${attachments.length} реальных изображени${attachments.length === 1 ? 'е' : 'я'} к этой задаче. Для КАЖДОГО изображения обязательно вызови инструмент vision_analyze с его file path до формирования плана: сначала загрузи изображение в контекст, затем анализируй только то, что видишь. Не анализируй имя, путь или подпись вместо изображения; не придумывай визуальные детали. Если изображение недоступно или vision_analyze недоступен, укажи BLOCKED для этого изображения, а не имитируй анализ. План без успешного vision_analyze для каждого файла будет отклонён Studio.\n${lines.join('\n')}`;
}

function normalizeImageInput(value) {
  return path.resolve(String(value || '').replace(/^file:\/\//i, ''));
}

function parseToolOutput(output) {
  const text = typeof output === 'string' ? output : JSON.stringify(output ?? '');
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch { return null; }
}

function imageLogText(value) {
  return String(value || '')
    .replace(/data:image\/[^;,\s]+;base64,[A-Za-z0-9+/=]+/gi, '[IMAGE DATA REDACTED]')
    .slice(0, 8000);
}

async function validateImagePaths(imagePaths = []) {
  const valid = [];
  for (const imagePath of imagePaths) {
    const abs = path.resolve(String(imagePath || ''));
    const st = await fsp.lstat(abs).catch(() => null);
    if (!st?.isFile() || st.isSymbolicLink()) {
      throw new Error(`Вложение недоступно для vision: ${path.basename(abs || 'файл')}`);
    }
    valid.push(abs);
  }
  return valid;
}

export function assertVisionEvidence(result, imagePaths = []) {
  if (!imagePaths.length) return;
  const analyzed = new Set((result.images?.analyzedPaths || []).map(normalizeImageInput));
  const missing = imagePaths
    .map(normalizeImageInput)
    .filter((imagePath) => !analyzed.has(imagePath));
  if (missing.length) {
    throw Object.assign(new Error(`Hermes не подтвердил успешный vision_analyze для ${missing.length} из ${imagePaths.length} изображений. План отклонён: Studio не принимает имитацию визуального анализа.`), {
      code: 'VISION_NOT_ANALYZED',
      log: result.log || [],
    });
  }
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

function eventError(event) {
  if (!event || typeof event !== 'object') return '';
  const value = event.error || event.error_message || '';
  if (!value) return '';
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value); } catch { return String(value); }
}

function toolResultSize(event) {
  const value = event.output ?? event.result ?? event.text ?? '';
  if (typeof value === 'string') return value.length;
  if (value == null) return 0;
  try { return JSON.stringify(value).length; } catch { return 0; }
}

function compactActionTarget(input = {}) {
  const value = input.path || input.file || input.image_url || input.command
    || input.query || input.pattern || input.url || input.cwd || '';
  return sanitizeDiagnostic(String(value).replace(/\s+/g, ' ').trim(), 320);
}

function actionFromTool(name, input = {}) {
  return {
    name: sanitizeDiagnostic(String(name || 'tool'), 80),
    target: compactActionTarget(input),
  };
}

function checkpointFromState(state, error = '') {
  const text = sanitizeDiagnostic(state.result || state.text || '', 30_000).trim();
  const actions = state.actions.slice(-200);
  const observations = [...new Set(actions.map((a) => `${a.name}${a.target ? `: ${a.target}` : ''}`))].slice(-120);
  const remaining = text.split('\n')
    .map((line) => line.trim())
    .filter((line) => /(остал|remaining|todo|next|не сделано|blocked|blocker|ожидает)/i.test(line))
    .slice(0, 12)
    .join('\n');
  const report = [text, remaining ? `Что осталось:\n${remaining}` : ''].filter(Boolean).join('\n\n');
  return {
    phase: state.phase,
    sessionId: state.sessionId || '',
    text: report,
    remaining,
    actions,
    observations,
    results: (state.results || []).slice(-120),
    checked: observations.filter((line) => /^(read_file|terminal|tool_result|vision_analyze)/i.test(line)),
    error: sanitizeDiagnostic(error || state.structuredError || '', 1200),
    tokens: state.tokens || null,
    analyzedPaths: [...state.analyzedImages],
    failedPaths: [...state.failedVisionImages],
  };
}

function checkpointSignature(checkpoint = {}) {
  const actions = (checkpoint.actions || []).map((a) => `${a.name}:${a.target || ''}`).join('|');
  const results = (checkpoint.results || []).map((r) => `${r.name}:${r.hash || ''}:${r.size || 0}`).join('|');
  const text = String(checkpoint.text || '').replace(/\s+/g, ' ').trim();
  return `${actions}\n${results}\n${text.slice(0, 30_000)}\n${checkpoint.error || ''}`;
}

function checkpointProgress(previous, current = {}) {
  if (!previous) return true;
  if (String(current.text || '') !== String(previous.text || '')) return true;
  const previousActions = new Set((previous.actions || []).map((a) => `${a.name}:${a.target || ''}`));
  if ((current.actions || []).some((a) => !previousActions.has(`${a.name}:${a.target || ''}`))) return true;
  if ((current.observations || []).some((line) => !(previous.observations || []).includes(line))) return true;
  const previousResults = new Set((previous.results || []).map((r) => `${r.name}:${r.hash || ''}:${r.size || 0}`));
  if ((current.results || []).some((r) => !previousResults.has(`${r.name}:${r.hash || ''}:${r.size || 0}`))) return true;
  return false;
}

function handoffBlock(checkpoint, { phase, worktree = '', current = null } = {}) {
  if (!checkpoint) return '';
  const actions = (checkpoint.actions || []).slice(-80).map((a) => `- ${a.name}${a.target ? `: ${a.target}` : ''}`).join('\n');
  const text = String(checkpoint.text || '').trim();
  return `\n\n# HANDOFF CHECKPOINT FROM PREVIOUS TECHNICAL SESSION\nЭто продолжение уже разрешённой работы, а не новый запуск. Сохрани текущий ${phase === 'plan' ? 'snapshot/worktree' : 'worktree'} и утверждённый план; не начинай заново и не повторяй уже выполненные действия.\n${worktree ? `Worktree: ${worktree}\n` : ''}${current ? `Текущее состояние: HEAD ${current.head || '—'}, изменено файлов: ${current.changedCount ?? '—'}.\n` : ''}Предыдущая сессия была прервана техническим лимитом; её фактический отчёт сохранён ниже.\n\n## Что уже изучено / проверено / выполнено\n${text || 'Полный отчёт не был получен; используй перечисленные ниже действия и фактическое состояние файлов.'}\n\n## Действия предыдущей сессии\n${actions || '- Данные о действиях не были получены.'}\n\nПродолжай с этого checkpoint. Не повторяй эти чтения, проверки и уже завершённые изменения без необходимости; сначала определи, какие пункты плана ещё не выполнены.`;
}

export async function runHermesProcess({ binary, prompt, cwd, model, effort, phase = 'plan', runId, onLog, onPid, imagePaths = [] }) {
  const validImages = await validateImagePaths(imagePaths);
  const tempDir = ensureDir(path.join(os.homedir(), '.hermes', 'cache', 'sapun-agent-prompts'));
  const promptFile = path.join(tempDir, `${runId}-${Date.now()}.txt`);
  await fsp.writeFile(promptFile, prompt, 'utf8');
  const toolsets = ['terminal', 'file', 'code_execution', ...(validImages.length ? ['vision'] : [])];
  const args = [
    'chat', '--query-file', promptFile, '--oneshot', '--quiet', '--format', 'stream-json',
    '--model', model, '--provider', 'deepseek', '--reasoning', effort,
    '--toolsets', toolsets.join(','), '--in', cwd, '--source', 'tool',
  ];
  // Deliberately no --max-turns and no --run-budget: those are Studio-created
  // limits. Hermes may still apply its own configured session limit; the
  // execution loop below continues in a new technical session when that happens.
  // The Hermes gateway CLI rejects the TUI-only --image option. The supported
  // route is the real vision_analyze tool: it loads each explicit local file
  // into the model context through Hermes' native vision path (or the
  // configured auxiliary vision model when native attachment is unavailable).
  const child = spawn(binary, args, {
    cwd, env: cleanEnv(), detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const state = {
    child, pid: child.pid, text: '', result: null, error: '', stopped: false, stopReason: '', log: [],
    phase, exitCode: null, exitSignal: '', timedOut: false,
    structuredError: '', resultEvent: null, malformedLines: 0, lineOverflow: 0,
    stderrLines: [], stderrText: '',
    imageInputs: validImages.length, nativeImages: 0, visionCalls: 0,
    visionPaths: new Set(), analyzedImages: new Set(), failedVisionImages: new Set(),
    visionByCallId: new Map(), sessionId: '', effectiveModel: '', tokens: null,
    actions: [], results: [],
  };
  processes.set(runId, state);
  onPid?.(child.pid);
  const push = (text) => {
    const msg = sanitizeDiagnostic(String(text || '').trim(), 8000);
    if (!msg) return;
    const entry = { at: nowIso(), message: msg };
    state.log.push(entry);
    if (state.log.length > 500) state.log.splice(0, state.log.length - 500);
    onLog?.(entry);
  };
  if (validImages.length) push(`vision: ${validImages.length} изображени${validImages.length === 1 ? 'е' : 'я'}; проверка через vision_analyze для каждого файла`);

  const handleEvent = (event) => {
    if (!event || typeof event !== 'object') return;
    const type = String(event.type || '');
    if (event.error || type === 'error') {
      state.structuredError = sanitizeDiagnostic(eventError(event) || (type === 'error' ? event.text : ''), 2500);
    }
    if (type === 'text' && event.text) {
      state.text += String(event.text);
    } else if (type === 'result') {
      state.result = event.text || state.text;
      state.resultEvent = event;
      if (event.model) state.effectiveModel = event.model;
      if (event.tokens) state.tokens = event.tokens;
      if (event.error) state.structuredError = sanitizeDiagnostic(eventError(event), 2500);
      push(`result: ${((state.result || '').length)} симв.${event.exit_code === undefined ? '' : ` · exit ${event.exit_code}`}`);
    } else if (type === 'system' && event.subtype === 'init') {
      state.effectiveModel = event.model || model;
      if (event.session_id) state.sessionId = event.session_id;
      push(`runner: ${event.model || model}`);
    } else if (['tool', 'tool_use', 'tool_call', 'tool_result'].includes(type)) {
      const toolName = String(event.name || event.tool || 'tool');
      const callId = String(event.tool_call_id || event.call_id || '');
      const input = event.input || event.arguments || {};
      if (type === 'tool_use' || type === 'tool_call') {
        state.actions.push(actionFromTool(toolName, input));
        if (state.actions.length > 200) state.actions.splice(0, state.actions.length - 200);
      }
      if (type === 'tool_result') {
        const output = event.output ?? event.result ?? event.text ?? '';
        const serialized = typeof output === 'string' ? output : JSON.stringify(output ?? '');
        state.results.push({
          name: sanitizeDiagnostic(toolName, 80),
          size: serialized.length,
          hash: crypto.createHash('sha256').update(serialized).digest('hex').slice(0, 20),
        });
        if (state.results.length > 200) state.results.splice(0, state.results.length - 200);
      }
      if (/vision_analyze/i.test(toolName) && (type === 'tool_use' || type === 'tool_call')) {
        const rawImage = input.image_url || input.path || input.file || '';
        const imagePath = rawImage ? normalizeImageInput(rawImage) : '';
        if (imagePath) {
          state.visionCalls += 1;
          state.visionPaths.add(imagePath);
          if (callId) state.visionByCallId.set(callId, imagePath);
          push(`vision_analyze: loading ${path.basename(imagePath)}`);
        }
      } else if (/vision_analyze/i.test(toolName) && type === 'tool_result') {
        const parsed = parseToolOutput(event.output);
        const resultText = JSON.stringify(parsed || event.output || '');
        const failed = parsed?.is_error === true || parsed?.success === false
          || /"is_error"\s*:\s*true/.test(resultText);
        const imagePath = state.visionByCallId.get(callId) || '';
        if (imagePath) {
          if (failed) state.failedVisionImages.add(imagePath);
          else state.analyzedImages.add(imagePath);
        }
        push(`vision_analyze: result ${failed ? 'ERROR' : 'received'}${imagePath ? ` · ${path.basename(imagePath)}` : ''}`);
      }
      // Never persist or display an entire tool result. Most of the old
      // unreadable error sheet was source code returned by read_file/terminal.
      const size = toolResultSize(event);
      const detail = type === 'tool_result' && /vision_analyze/i.test(toolName)
        ? 'result received'
        : size ? `${size} симв. результата` : '';
      push(`[${type}] ${toolName}${detail ? ` · ${detail}` : ''}`);
    }
  };

  const consumeStdoutLine = (line) => {
    const parsed = parseJsonLine(line);
    if (!parsed.ok) {
      state.malformedLines += 1;
      if (state.malformedLines <= 3) push(`stream-json: повреждённая строка · ${line.length} симв.`);
      return;
    }
    if (parsed.event) handleEvent(parsed.event);
  };
  const stdoutBuffer = new Utf8LineBuffer();
  let stdoutEnded = false;
  const flushStdout = () => {
    if (stdoutEnded) return;
    stdoutEnded = true;
    for (const line of stdoutBuffer.end()) consumeStdoutLine(line);
    state.lineOverflow += stdoutBuffer.overflowCount;
  };
  child.stdout.on('data', (buf) => {
    for (const line of stdoutBuffer.push(buf)) consumeStdoutLine(line);
  });
  child.stdout.on('end', flushStdout);

  const stderrBuffer = new Utf8LineBuffer({ maxLineBytes: 256 * 1024 });
  let stderrEnded = false;
  const consumeStderrLine = (line) => {
    const clean = sanitizeDiagnostic(line, 1200).trim();
    if (!clean) return;
    state.stderrLines.push(clean);
    if (state.stderrLines.length > 40) state.stderrLines.shift();
    state.stderrText = state.stderrLines.join('\n').slice(-5000);
    push(`[stderr] ${clean}`);
  };
  const flushStderr = () => {
    if (stderrEnded) return;
    stderrEnded = true;
    for (const line of stderrBuffer.end()) consumeStderrLine(line);
    state.lineOverflow += stderrBuffer.overflowCount;
  };
  child.stderr.on('data', (buf) => {
    for (const line of stderrBuffer.push(buf)) consumeStderrLine(line);
  });
  child.stderr.on('end', flushStderr);

  const exit = await new Promise((resolve) => {
    child.once('close', (code, signal) => resolve({ code, signal }));
    child.once('error', (err) => resolve({ code: null, signal: '', spawnError: err }));
  });
  flushStdout();
  flushStderr();
  processes.delete(runId);
  try { await fsp.rm(promptFile, { force: true }); } catch { /* temp cleanup */ }
  state.exitCode = exit.code;
  state.exitSignal = exit.signal || '';
  if (exit.spawnError) state.structuredError = sanitizeDiagnostic(exit.spawnError.message, 2500);
  if (state.stopped && state.stopReason === 'owner') {
    throw Object.assign(new Error('Выполнение остановлено'), { code: 'STOPPED', log: state.log });
  }
  if (state.timedOut || exit.code !== 0 || state.structuredError) {
    const diagnosis = classifyHermesFailure({
      phase,
      exitCode: exit.code,
      signal: exit.signal,
      timedOut: false,
      resultEvent: state.resultEvent,
      errorEvent: state.structuredError ? { error: state.structuredError } : null,
      stderrText: state.stderrText,
      malformedLines: state.malformedLines,
    });
    push(`diagnostic: ${diagnosis.code}`);
    for (const line of diagnosticSummary({
      phase,
      exitCode: exit.code,
      signal: exit.signal,
      timedOut: false,
      malformedLines: state.malformedLines,
      lineOverflow: state.lineOverflow,
      stderrText: state.stderrText,
      structuredError: state.structuredError,
      sessionId: state.sessionId || '',
      effectiveModel: state.effectiveModel || model,
    }).split('\n')) push(line);
    throw Object.assign(new Error(diagnosis.message), {
      code: diagnosis.code,
      hint: diagnosis.hint,
      log: state.log,
      diagnostics: diagnosis,
      resumable: diagnosis.resumable === true,
      phase,
      sessionId: state.sessionId || '',
      text: (state.result || state.text || '').trim(),
      checkpoint: checkpointFromState(state, diagnosis.message),
      actions: [...state.actions],
      tokens: state.tokens || null,
      effectiveModel: state.effectiveModel || model,
    });
  }
  return {
    text: (state.result || state.text || '').trim(),
    log: state.log,
    effectiveModel: state.effectiveModel || model,
    tokens: state.tokens || null,
    pid: state.pid,
    sessionId: state.sessionId || '',
    phase,
    checkpoint: checkpointFromState(state),
    actions: [...state.actions],
    images: {
      requested: validImages.length, native: state.nativeImages, visionCalls: state.visionCalls,
      analyzedPaths: [...state.analyzedImages], failedPaths: [...state.failedVisionImages],
    },
  };
}

export async function planWithHermes({ discovery, model, effort, context, task, repoPath, planDir = '', runId, onLog, onPid, attachments = [], onProgress }) {
  const selected = validateSelection(discovery, { model, effort });
  validateVisionSelection(discovery, { model: selected.id, attachmentCount: attachments.length });
  const imagePaths = attachments.map((a) => a.path).filter(Boolean);
  const cwd = planDir || repoPath;
  const sourceBefore = await readRepoState(repoPath);
  if (sourceBefore.error) throw new Error(sourceBefore.error);
  const before = await readRepoState(cwd);
  if (before.error) throw new Error(before.error);
  const screenshotSection = attachmentPrompt(attachments);
  const basePrompt = `${context}\n\n${screenshotSection ? `${screenshotSection}\n\n` : ''}# OWNER TASK\n${task ? `${task.title}\n${task.description}` : 'Задача не указана.'}\n\n# MODE: PLAN ONLY\nYou are preparing an implementation plan, not editing code. This run is in an isolated snapshot at ${cwd}. Do not modify any file, do not commit, do not push, do not deploy. Inspect only if necessary. Return a concise plan in Russian with these headings:\n1. Цель и границы\n2. Файлы и изменения\n3. Риски и Template Lock\n4. Проверка и acceptance\n5. Что НЕ будет изменено\nEnd with the exact line: PLAN_ONLY\n`;
  const analyzedPaths = new Set();
  const failedPaths = new Set();
  let previousCheckpoint = null;
  let previousSignature = '';
  let noProgress = 0;
  let session = 0;
  const sessionLog = [];
  while (true) {
    session += 1;
    const prompt = `${basePrompt}${session > 1 ? handoffBlock(previousCheckpoint, { phase: 'plan', worktree: cwd }) : ''}`;
    onLog?.({ at: nowIso(), message: session === 1 ? 'plan: isolated snapshot' : `plan: continuation session ${session} in the same snapshot` });
    try {
      const result = await runHermesProcess({
        binary: discovery.executable, prompt, cwd, model: selected.id, effort,
        phase: 'plan', runId, onLog, onPid, imagePaths,
      });
      for (const file of result.images?.analyzedPaths || []) analyzedPaths.add(file);
      for (const file of result.images?.failedPaths || []) failedPaths.add(file);
      const after = await readRepoState(cwd);
      const sourceAfter = await readRepoState(repoPath);
      if (sourceAfter.head !== sourceBefore.head || sourceAfter.dirty !== sourceBefore.dirty || sourceAfter.status !== sourceBefore.status) {
        throw new Error('PLAN ONLY был остановлен: исходный репозиторий изменился во время планирования. Изменения не утверждены.');
      }
      if (after.head !== before.head || after.dirty !== before.dirty || after.status !== before.status) {
        throw new Error('План был отклонён: Hermes изменил изолированный snapshot во время режима PLAN ONLY. Изменения не утверждены.');
      }
      if (!/PLAN_ONLY/i.test(result.text)) throw new Error('Hermes не вернул явный план (PLAN_ONLY). План не сохранён.');
      const combined = {
        ...result,
        sessions: session,
        sessionLog,
        images: { ...(result.images || {}), analyzedPaths: [...analyzedPaths], failedPaths: [...failedPaths] },
      };
      assertVisionEvidence(combined, imagePaths);
      return combined;
    } catch (err) {
      if (err.code === 'STOPPED') throw err;
      const after = await readRepoState(cwd);
      const sourceAfter = await readRepoState(repoPath);
      if (sourceAfter.head !== sourceBefore.head || sourceAfter.dirty !== sourceBefore.dirty || sourceAfter.status !== sourceBefore.status
        || after.head !== before.head || after.dirty !== before.dirty || after.status !== before.status) {
        throw Object.assign(new Error('PLAN ONLY был остановлен: snapshot или source изменился во время планирования. Изменения не утверждены.'), { code: 'SCOPE_VIOLATION', log: err.log || [] });
      }
      const checkpoint = err.checkpoint || {
        phase: 'plan', text: err.text || '', actions: [], observations: [],
        checked: [], error: err.message, analyzedPaths: [], failedPaths: [],
      };
      for (const file of checkpoint.analyzedPaths || []) analyzedPaths.add(file);
      for (const file of checkpoint.failedPaths || []) failedPaths.add(file);
      const signature = checkpointSignature(checkpoint);
      const meaningful = checkpointProgress(previousCheckpoint, checkpoint);
      noProgress = !meaningful && signature === previousSignature ? noProgress + 1 : 0;
      previousCheckpoint = checkpoint;
      previousSignature = signature;
      sessionLog.push({ session, at: nowIso(), code: err.code || 'ERROR', meaningful, actions: (checkpoint.actions || []).length });
      onProgress?.({ session, sessions: session, checkpoint, meaningful, error: err.message || String(err), phase: 'plan' });
      if (!isResumableFailure(err)) throw Object.assign(err, { sessions: session, sessionLog, checkpoint });
      if (noProgress >= 2) {
        throw Object.assign(new Error('Похоже на зацикливание планирования: несколько технических сессий повторяют одни и те же действия и ошибку без нового содержательного результата.'), {
          code: 'LOOP_DETECTED', hint: 'Проверьте blocker и сохранённый план; повтор возможен после устранения причины.',
          log: err.log || [], sessions: session, checkpoint, lastError: err.message || String(err),
        });
      }
      onLog?.({ at: nowIso(), message: `plan: technical session ${session} ended (${err.code}); continuing with checkpoint` });
    }
  }
}

const stoppedRuns = new Set();

export async function executeWithHermes({ discovery, model, effort, context, task, plan, worktree, baseHead = '', runId, onLog, onPid, attachments = [], onProgress, shouldStop, initialSessions = 0, initialHandoff = null }) {
  const selected = validateSelection(discovery, { model, effort });
  validateVisionSelection(discovery, { model: selected.id, attachmentCount: attachments.length });
  const imagePaths = attachments.map((a) => a.path).filter(Boolean);
  const screenshotSection = attachmentPrompt(attachments);
  const firstProgress = await worktreeProgressSummary(worktree, baseHead);
  let lastFingerprint = firstProgress.fingerprint;
  let previousCheckpoint = initialHandoff;
  let previousSignature = initialHandoff ? checkpointSignature(initialHandoff) : '';
  let noProgress = 0;
  let session = Number(initialSessions) || 0;
  const sessionLog = [];
  stoppedRuns.delete(runId);

  while (true) {
    if (stoppedRuns.has(runId) || shouldStop?.()) {
      throw Object.assign(new Error('Выполнение остановлено владельцем'), { code: 'STOPPED', log: [] });
    }
    session += 1;
    const current = await worktreeProgressSummary(worktree, baseHead);
    const handoff = previousCheckpoint
      ? handoffBlock(previousCheckpoint, { phase: 'execute', worktree, current })
      : (session === 1 ? '' : '\n\n# CONTINUATION SESSION\nПродолжай с текущего состояния worktree; не повторяй уже выполненные действия.');
    const prompt = `${context}\n\n${screenshotSection ? `${screenshotSection}\n\n` : ''}# OWNER TASK\n${task ? `${task.title}\n${task.description}` : ''}\n\n# APPROVED PLAN\n${plan}\n\n# MODE: EXECUTE APPROVED PLAN ONLY\nРаботай только в текущем worktree (${worktree}). Реализуй ровно утверждённый план. Не меняй защищённую композицию Template Lock без отдельного решения владельца. Не делай commit, push, merge, deploy и не запускай production-команды. Не изменяй файлы за пределами worktree. Верни краткий отчёт: что изменено, какие файлы, как проверено, остаточные риски.${handoff}`;
    onLog?.({ at: nowIso(), message: session === 1 ? `session ${session}: execute in ${worktree}` : `session ${session}: continuation in the same worktree; ${current.changedCount} changed files` });
    try {
      const result = await runHermesProcess({
        binary: discovery.executable, prompt, cwd: worktree, model: selected.id, effort,
        phase: 'execute', runId, onLog, onPid, imagePaths,
      });
      assertVisionEvidence(result, imagePaths);
      return { ...result, sessions: session, sessionLog, checkpoint: result.checkpoint || null };
    } catch (err) {
      if (err.code === 'STOPPED' || stoppedRuns.has(runId)) throw err;
      const after = await worktreeProgressSummary(worktree, baseHead);
      const progressed = after.fingerprint !== lastFingerprint;
      lastFingerprint = after.fingerprint;
      const checkpoint = err.checkpoint || {
        phase: 'execute', text: err.text || '', actions: [], observations: [],
        checked: [], error: err.message, analyzedPaths: [], failedPaths: [],
      };
      const signature = checkpointSignature(checkpoint);
      const meaningful = progressed || checkpointProgress(previousCheckpoint, checkpoint);
      noProgress = !meaningful && signature === previousSignature ? noProgress + 1 : 0;
      previousCheckpoint = checkpoint;
      previousSignature = signature;
      sessionLog.push({ session, at: nowIso(), code: err.code || 'ERROR', meaningful, progressed, changedCount: after.changedCount });
      onProgress?.({
        session,
        sessions: session,
        progressed,
        meaningful,
        changedCount: after.changedCount,
        files: after.files,
        diffStat: after.diffStat,
        fingerprint: after.fingerprint,
        lastError: err.message || String(err),
        checkpoint,
        noProgress,
      });
      if (!isResumableFailure(err)) {
        throw Object.assign(err, { sessions: session, sessionLog, progress: after, checkpoint });
      }
      if (noProgress >= 2) {
        throw Object.assign(new Error('Похоже на зацикливание: несколько технических сессий повторяют одни и те же действия и ошибку без нового содержательного результата. Разработка остановлена, чтобы не повторять бесполезные действия.'), {
          code: 'LOOP_DETECTED',
          hint: 'Проверьте blocker и сохранённые изменения; продолжение возможно только после устранения причины.',
          log: err.log || [],
          sessions: session,
          progress: after,
          checkpoint,
          lastError: err.message || String(err),
        });
      }
      onLog?.({ at: nowIso(), message: `session ${session}: technical session limit (${err.code}); continuing with checkpoint` });
    }
  }
}

export function stopRun(runId) {
  stoppedRuns.add(runId);
  const state = processes.get(runId);
  if (!state) return false;
  state.stopped = true;
  state.stopReason = 'owner';
  try { process.kill(-state.child.pid, 'SIGTERM'); } catch { /* already gone */ }
  setTimeout(() => {
    try { process.kill(-state.child.pid, 'SIGKILL'); } catch { /* already gone */ }
  }, 3000).unref();
  return true;
}

export function isRunAlive(runId) {
  return processes.has(runId);
}

export function resetRunStop(runId) {
  stoppedRuns.delete(runId);
}

export function resetCapabilityCache() {
  cache.clear();
}
