import { StringDecoder } from 'node:string_decoder';

// A single stream-json line can be large (tool results), but must never be
// unbounded. If a producer forgets a newline, discard the runaway tail instead
// of growing the Studio process until it is killed.
export const MAX_STREAM_LINE_BYTES = 2 * 1024 * 1024;

export class Utf8LineBuffer {
  constructor({ maxLineBytes = MAX_STREAM_LINE_BYTES } = {}) {
    this.decoder = new StringDecoder('utf8');
    this.maxLineBytes = maxLineBytes;
    this.buffer = '';
    this.overflowCount = 0;
  }

  push(chunk) {
    if (!chunk || !chunk.length) return [];
    this.buffer += this.decoder.write(chunk);
    const lines = [];
    let newline;
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      let line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (line.length > this.maxLineBytes) {
        this.overflowCount += 1;
        lines.push('');
      } else {
        lines.push(line);
      }
    }
    if (this.buffer.length > this.maxLineBytes) {
      this.buffer = '';
      this.overflowCount += 1;
      lines.push('');
    }
    return lines;
  }

  end() {
    this.buffer += this.decoder.end();
    const lines = [];
    if (this.buffer) {
      let line = this.buffer;
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (line.length > this.maxLineBytes) {
        this.overflowCount += 1;
        line = '';
      }
      lines.push(line);
      this.buffer = '';
    }
    return lines;
  }
}

export function parseJsonLine(line) {
  const text = String(line || '').trim();
  if (!text) return { ok: true, event: null, empty: true };
  try {
    const event = JSON.parse(text);
    return { ok: true, event: event && typeof event === 'object' ? event : null };
  } catch {
    return { ok: false, event: null };
  }
}

export function sanitizeDiagnostic(value, max = 3000) {
  return String(value ?? '')
    .replace(/data:image\/[^;,\s]+;base64,[A-Za-z0-9+/=]+/gi, '[image data redacted]')
    .replace(/(sk-[A-Za-z0-9_-]{8,})/g, '[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
    .replace(/(api[_-]?key[=:]\s*)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/\r/g, '')
    .slice(0, max);
}

function compact(value, max = 500) {
  return sanitizeDiagnostic(String(value || '').replace(/\s+/g, ' ').trim(), max);
}

function eventErrorText(event) {
  if (!event || typeof event !== 'object') return '';
  const value = event.error || event.error_message || (event.type === 'error' ? event.message : '') || '';
  if (!value) return '';
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value); } catch { return String(value); }
}

/**
 * Turn exit/stderr/structured-event data into a short, actionable diagnosis.
 * The returned text is deliberately free of tool output and source code.
 */
export function classifyHermesFailure({
  phase = 'plan',
  exitCode,
  signal = '',
  timedOut = false,
  maxTurns = 0,
  errorEvent = null,
  resultEvent = null,
  stderrText = '',
  malformedLines = 0,
} = {}) {
  const execute = String(phase).toLowerCase() === 'execute';
  const structured = eventErrorText(errorEvent) || eventErrorText(resultEvent);
  const haystack = `${structured}\n${stderrText}`.toLowerCase();
  const retryHint = execute
    ? 'Проверьте сохранённые изменения в worktree. Повторный запуск — отдельное решение владельца; Studio не запускает AI автоматически.'
    : 'Повторите подготовку плана. Описание задачи и скриншоты сохранены; код проекта не изменялся.';

  if (timedOut) {
    return {
      code: 'TIMEOUT',
      message: execute
        ? 'Hermes не успел завершить разработку: превышен лимит времени. План сохранён, результат разработки не принят.'
        : 'Hermes не успел завершить подготовку плана: превышен лимит времени. План не сохранён.',
      hint: retryHint,
    };
  }
  if (/max[_ -]?iterations|max[_ -]?turns|turn budget|iterations? reached|лимит.*шаг/i.test(haystack)) {
    return {
      code: 'MAX_TURNS',
      resumable: true,
      message: execute
        ? `Hermes завершил техническую сессию${maxTurns ? ` (${maxTurns} шагов)` : ''}; Studio продолжит с сохранённого worktree.`
        : `Hermes завершил техническую сессию${maxTurns ? ` (${maxTurns} шагов)` : ''} во время планирования; Studio продолжит с сохранённого snapshot.`,
      hint: execute
        ? 'Изменения в worktree и утверждённый план сохранены; продолжение выполняется в новой технической сессии без повторного одобрения.'
        : 'Задача, snapshot и уже изученный контекст сохранены; Studio продолжит планирование без повторного одобрения.',
    };
  }
  if (/rate.?limit|too many requests|usage limit|quota|credits?|429/i.test(haystack)) {
    return {
      code: 'RATE_LIMIT',
      message: execute
        ? 'Провайдер DeepSeek временно ограничил запросы или исчерпан лимит. План сохранён, разработка не завершена.'
        : 'Провайдер DeepSeek временно ограничил запросы или исчерпан лимит.',
      hint: retryHint,
    };
  }
  if (/unauthori[sz]ed|forbidden|invalid api key|authentication|401|403/i.test(haystack)) {
    return {
      code: 'AUTH',
      message: execute
        ? 'Hermes не авторизовался у провайдера. План сохранён, разработка не завершена.'
        : 'Hermes не авторизовался у провайдера. Проверьте действующий ключ DeepSeek.',
      hint: retryHint,
    };
  }
  if (/context.*(length|window|too long)|maximum context|token limit|too many tokens/i.test(haystack)) {
    return {
      code: 'CONTEXT_LIMIT',
      message: execute
        ? 'Запрос превысил допустимый контекст провайдера. План сохранён, результат не принят.'
        : 'Запрос превысил допустимый контекст провайдера. Готового плана нет.',
      hint: retryHint,
    };
  }
  if (/unsupported (?:gateway )?cli|unknown option|unrecognized argument|invalid argument/i.test(haystack)) {
    return {
      code: 'UNSUPPORTED_ARGS',
      message: execute
        ? 'Hermes отклонил параметры запуска разработки. План сохранён, результат не принят.'
        : 'Hermes отклонил параметры запуска. Готового плана нет.',
      hint: retryHint,
    };
  }
  if (/enoent|command not found|not found|failed to spawn/i.test(haystack)) {
    return {
      code: 'RUNNER_MISSING',
      message: execute
        ? 'Не удалось запустить Hermes для разработки. План сохранён, результат не принят.'
        : 'Не удалось запустить Hermes. Проверьте установку и путь к исполняемому файлу.',
      hint: retryHint,
    };
  }
  if (/network|econn|etimedout|socket|connection|provider|api error|5\d\d/i.test(haystack)) {
    return {
      code: 'PROVIDER',
      message: execute
        ? 'Провайдер Hermes вернул ошибку во время разработки. План сохранён, результат не принят.'
        : 'Провайдер Hermes вернул ошибку соединения. Готового плана нет.',
      hint: retryHint,
    };
  }
  if (malformedLines > 0) {
    return {
      code: 'MALFORMED_STREAM',
      message: execute
        ? 'Hermes вернул повреждённый поток ответа во время разработки. План сохранён, результат не принят.'
        : 'Hermes вернул повреждённый поток ответа. Готового плана нет.',
      hint: retryHint,
    };
  }
  const code = exitCode === null || exitCode === undefined ? signal || 'unknown' : String(exitCode);
  return {
    code: 'RUNNER_FAILED',
    message: execute
      ? `Hermes завершил разработку с ошибкой${code ? ` (код ${code})` : ''}. План сохранён, результат не принят.`
      : `Hermes завершился с ошибкой${code ? ` (код ${code})` : ''}. Готового плана нет.`,
    hint: retryHint,
  };
}

export function isResumableFailure(error) {
  return Boolean(error?.resumable || error?.diagnostics?.resumable) && error?.code === 'MAX_TURNS';
}

export function diagnosticSummary({
  phase = '',
  exitCode,
  signal = '',
  timedOut = false,
  maxTurns = 0,
  malformedLines = 0,
  lineOverflow = 0,
  stderrText = '',
  structuredError = '',
  sessionId = '',
  effectiveModel = '',
} = {}) {
  const lines = [
    `exit=${exitCode ?? signal ?? 'unknown'}`,
    `timed_out=${timedOut ? 'yes' : 'no'}`,
    `max_turns=${maxTurns || 'unknown'}`,
    `malformed_lines=${malformedLines}`,
    `line_overflows=${lineOverflow}`,
  ];
  if (phase) lines.push(`phase=${phase}`);
  if (sessionId) lines.push(`session=${sessionId}`);
  if (effectiveModel) lines.push(`effective_model=${effectiveModel}`);
  if (structuredError) lines.push(`error_event=${compact(structuredError, 500)}`);
  const tail = sanitizeDiagnostic(stderrText, 1600).trim();
  if (tail) lines.push(`stderr_tail=${tail}`);
  return lines.join('\n');
}
