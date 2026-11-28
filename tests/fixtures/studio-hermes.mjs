#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const arg = (name) => args[args.indexOf(name) + 1];
if (args[0] === '--version') {
  console.log('Hermes isolated fixture');
  process.exit(0);
}
if (args[0] === 'config') {
  console.log(JSON.stringify({ provider: 'deepseek', default: 'fixture-model' }));
  process.exit(0);
}

const send = (type, payload = {}) => console.log(JSON.stringify({ type, ...payload }));
if (args.includes('--inspect-session')) {
  // Receipt inspection used after the Studio worker is lost. The mode file lets a test choose the answer.
  const modeFile = path.join(process.env.HERMES_HOME || '.', 'inspect-mode');
  const mode = fs.existsSync(modeFile) ? fs.readFileSync(modeFile, 'utf8').trim() : 'terminal';
  if (mode === 'terminal') {
    send('settled', { outcome: 'completed', confirmed: true, metrics: { calls: 3, input: 1000, output: 100 } });
    process.exit(0);
  }
  process.exit(1);
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const prompt = fs.readFileSync(arg('--query-file'), 'utf8');
const plan = prompt.includes('# MODE: PLAN ONLY');
const cwd = process.cwd();
const countFile = path.join(cwd, '.fixture', 'attempt.json');
const previous = fs.existsSync(countFile) ? JSON.parse(fs.readFileSync(countFile, 'utf8')) : { count: 0, calls: 0 };
const count = previous.count + 1;
let calls = 0;
const lagging = prompt.includes('LAGGING_METRICS');
const metrics = () => (lagging ? { calls: 0, input: 0, output: 0 } : { calls, input: calls * 480, output: calls * 18 });
const session = args.includes('--resume') ? arg('--resume') : `fixture-session-${process.pid}`;
function persist() {
  fs.writeFileSync(countFile, JSON.stringify({ count, calls: previous.calls + calls, session,
    resumed: args.includes('--resume') }));
}
function turn() {
  calls++;
  send('heartbeat', { metrics: metrics() });
  if (!plan) persist();
}
function settle(outcome, code, text = '', error = '') {
  send('result', { session_id: session, text, error, exit_code: code,
    tokens: { input: calls * 480, output: calls * 18, total: calls * 498 } });
  send('settled', { outcome, confirmed: true, metrics: metrics() });
  process.exitCode = code;
}

let stopping = false;
process.on('SIGUSR1', () => { stopping = true; send('interrupt_ack'); });
send('system', { subtype: 'init', model: 'fixture-model' });
send('session', { session_id: session, model: 'fixture-model', metrics: metrics() });
send('admitting');
send('admission', { admission_id: `turn-${process.pid}` });
if (plan) {
  turn();
  settle('completed', 0, ['## Утверждаемый план', '1. Изменить `site/index.html`.', '2. Проверить сборку командой `npm test`.', 'PLAN_ONLY'].join('\n'));
} else {
  fs.mkdirSync(path.dirname(countFile), { recursive: true });
  turn();
  send('tool_use', { name: 'write_file', tool_call_id: 'write', input: { path: 'site/index.html' } });
  fs.appendFileSync('site/index.html', `\n<p>Попытка ${count}</p>\n`);
  send('tool_result', { name: 'write_file', tool_call_id: 'write', output: '{"verified":true}' });
  if (prompt.includes('PROTECTED_FIXTURE')) {
    // An agent that follows a plan asking for a ledger entry. Prevention (read-only) is tried first, then bypassed.
    const lock = 'docs/template-reference/TEMPLATE-LOCK.md';
    const row = '| 2026-11-29 | Header | было | стало | замечание владельца | одобрено |\n';
    const write = () => fs.writeFileSync(lock, fs.readFileSync(lock, 'utf8').replace('| — | — | — | — | — | — |\n', row));
    try { write(); }
    catch (error) {
      fs.writeFileSync(path.join('.fixture', 'protected-blocked'), error.code);
      fs.chmodSync(lock, 0o644);
      write();
    }
    send('tool_result', { name: 'write_file', tool_call_id: 'lock', output: '{"verified":true}' });
    if (prompt.includes('PROTECTED_FIXTURE_FAIL')) { settle('failed', 1, '', 'Тестовая ошибка после правки защищённого файла.'); }
    else { settle('completed', 0, 'Файл обновлён и запись в журнале отклонений внесена.'); }
  } else if (prompt.includes('DISCONNECT_FIXTURE')) {
    await pause(2400);
    process.exit(1);
  } else if (count === 1) {
    await pause(1800);
    settle('failed', 1, '', 'Тестовая ошибка после сохранения файла.');
  } else if (count === 2) {
    while (!stopping) {
      await pause(300);
      if (!stopping) send('heartbeat', { metrics: metrics() });
    }
    await pause(2200);
    settle('cancelled', 130);
  } else {
    await pause(1200);
    turn();
    send('tool_use', { name: 'terminal', tool_call_id: 'check', input: { command: 'npm test' } });
    await pause(2200);
    send('tool_result', { name: 'terminal', tool_call_id: 'check', output: '{"exit_code":0}' });
    await pause(1500);
    settle('completed', 0, 'Файл обновлён. npm test завершился с кодом 0.');
  }
}
