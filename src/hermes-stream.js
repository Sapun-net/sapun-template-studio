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
  const value = event.error || event.error_message || event.message || '';
  if (!value) return '';
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value); } catch { return String(value); }
}

/**
 * Turn exit/stderr/structured-event data into a short, actionable diagnosis.
 * The returned text is deliberately free of tool output and source code.
 */
export function classifyHermesFailure({
  exitCode,
  signal = '',
  timedOut = false,
  maxTurns = 0,
  errorEvent = null,
  resultEvent = null,
  stderrText = '',
  malformedLines = 0,
} = {}) {
  const structured = eventErrorText(errorEvent) || eventErrorText(resultEvent);
  const haystack = `${structured}\n${stderrText}`.toLowerCase();

  if (timedOut) {
    return {
      code: 'TIMEOUT',
      message: 'Hermes не успел завершить подготовку плана: превышен лимит времени. План не сохранён.',
      hint: 'Повторите подготовку плана. Описание задачи и скриншоты сохранены; код проекта не изменялся.',
    };
  }
  if (/max[_ -]?iterations|max[_ -]?turns|turn budget|iterations? reached|лимит.*шаг/i.test(haystack)) {
    return {
      code: 'MAX_TURNS',
      message: `Hermes исчерпал лимит шагов${maxTurns ? ` (${maxTurns})` : ''} до получения готового плана.`,
      hint: 'Повторите подготовку плана. Описание задачи и скриншоты сохранены; код проекта не изменялся.',
    };
  }
  if (/rate.?limit|too many requests|usage limit|quota|credits?|429/i.test(haystack)) {
    return {
      code: 'RATE_LIMIT',
      message: 'Провайдер DeepSeek временно ограничил запросы или исчерпан лимит.',
      hint: 'Подождите и повторите подготовку плана. Описание задачи и скриншоты сохранены.',
    };
  }
  if (/unauthori[sz]ed|forbidden|invalid api key|authentication|401|403/i.test(haystack)) {
    return {
      code: 'AUTH',
      message: 'Hermes не авторизовался у провайдера. Проверьте действующий ключ DeepSeek.',
      hint: 'Исправьте авторизацию и повторите подготовку плана; описание и скриншоты сохранены.',
    };
  }
  if (/context.*(length|window|too long)|maximum context|token limit|too many tokens/i.test(haystack)) {
    return {
      code: 'CONTEXT_LIMIT',
      message: 'Запрос превысил допустимый контекст провайдера. Готового плана нет.',
      hint: 'Сократите описание или повторите план на модели с большим контекстом; данные задачи сохранены.',
    };
  }
  if (/unsupported (?:gateway )?cli|unknown option|unrecognized argument|invalid argument/i.test(haystack)) {
    return {
      code: 'UNSUPPORTED_ARGS',
      message: 'Hermes отклонил параметры запуска. Готового плана нет.',
      hint: 'Проверьте диагностику и повторите план после обновления Hermes/Studio; данные задачи сохранены.',
    };
  }
  if (/enoent|command not found|not found|failed to spawn/i.test(haystack)) {
    return {
      code: 'RUNNER_MISSING',
      message: 'Не удалось запустить Hermes. Проверьте установку и путь к исполняемому файлу.',
      hint: 'Исправьте установку Hermes и повторите подготовку плана; данные задачи сохранены.',
    };
  }
  if (/network|econn|etimedout|socket|connection|provider|api error|5\d\d/i.test(haystack)) {
    return {
      code: 'PROVIDER',
      message: 'Провайдер Hermes вернул ошибку соединения. Готового плана нет.',
      hint: 'Проверьте сеть/провайдера и повторите подготовку плана; данные задачи сохранены.',
    };
  }
  if (malformedLines > 0) {
    return {
      code: 'MALFORMED_STREAM',
      message: 'Hermes вернул повреждённый поток ответа. Готового плана нет.',
      hint: 'Повторите подготовку плана и проверьте техническую диагностику; данные задачи сохранены.',
    };
  }
  const code = exitCode === null || exitCode === undefined ? signal || 'unknown' : String(exitCode);
  return {
    code: 'RUNNER_FAILED',
    message: `Hermes завершился с ошибкой${code ? ` (код ${code})` : ''}. Готового плана нет.`,
    hint: 'Повторите подготовку плана и проверьте техническую диагностику; данные задачи сохранены.',
  };
}

export function diagnosticSummary({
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
  if (sessionId) lines.push(`session=${sessionId}`);
  if (effectiveModel) lines.push(`effective_model=${effectiveModel}`);
  if (structuredError) lines.push(`error_event=${compact(structuredError, 500)}`);
  const tail = sanitizeDiagnostic(stderrText, 1600).trim();
  if (tail) lines.push(`stderr_tail=${tail}`);
  return lines.join('\n');
}
