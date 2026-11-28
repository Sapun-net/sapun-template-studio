import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runHermesProcess } from '../src/agent-runner.js';
import { classifyHermesFailure } from '../src/hermes-stream.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sapun-stream-test-'));

test('stream-json: split JSON, UTF-8 and stderr are assembled without leaking tool output', async () => {
  const fake = path.join(tmp, 'fake-hermes.js');
  const hugeCode = `const SECRET_SOURCE_CODE = "${'x'.repeat(6000)}";`;
  const events = [
    { type: 'system', subtype: 'init', model: 'deepseek-flash', session_id: 'fake-session' },
    { type: 'text', text: 'Привет' },
    { type: 'tool_use', name: 'read_file', input: { path: 'source.js' } },
    { type: 'tool_result', name: 'read_file', output: hugeCode },
    { type: 'result', error: 'max_iterations_reached (40/40)', exit_code: 1 },
  ];
  const payload = `${events.map((event) => JSON.stringify(event)).join('\n')}\n`;
  // Deliberately split inside multibyte Russian text and inside JSON objects.
  const bytes = Buffer.from(payload, 'utf8');
  const cut = [
    bytes.indexOf(Buffer.from('Привет')) + 1,
    bytes.indexOf(Buffer.from('source.js')) + 2,
    bytes.indexOf(Buffer.from('SECRET_SOURCE_CODE')) + 4,
    bytes.length - 2,
  ];
  const script = `#!/usr/bin/env node
const bytes = Buffer.from(${JSON.stringify(bytes.toString('base64'))}, 'base64');
const cuts = ${JSON.stringify(cut)};
const delay = () => new Promise((resolve) => setTimeout(resolve, 8));
(async () => {
  let start = 0;
  for (const end of cuts) {
    process.stdout.write(bytes.subarray(start, end));
    await delay();
    start = end;
  }
  process.stdout.write(bytes.subarray(start));
  process.stderr.write('Error: max_iterations_reached (40/40)\\n');
  process.exitCode = 1;
})();
`;
  fs.writeFileSync(fake, script, { mode: 0o755 });

  const logs = [];
  let failure;
  try {
    await runHermesProcess({
      binary: fake,
      prompt: 'test prompt',
      cwd: tmp,
      model: 'deepseek-flash',
      effort: 'high',
      phase: 'execute',
      runId: 'test-stream-json',
      onLog: (entry) => logs.push(entry.message),
    });
  } catch (err) {
    failure = err;
  }

  assert.ok(failure, 'the fake Hermes should fail with a nonzero exit');
  assert.equal(failure.code, 'MAX_TURNS');
  assert.match(failure.message, /техническую сессию/i);
  assert.equal(failure.resumable, true);
  assert.match(failure.hint, /worktree/i);
  assert.ok(logs.some((line) => line.includes('[tool_result] read_file')), 'tool result should have a short summary');
  assert.ok(!logs.join('\n').includes('SECRET_SOURCE_CODE'), 'tool source must not be dumped into the log');
  assert.ok(!logs.join('\n').includes('"type":"result"'), 'raw JSON lines must not become log text');
  assert.ok(failure.log.length < 30, 'diagnostic log should stay bounded');
});

test('execution failures keep the approved plan and never claim that the plan is missing', () => {
  const diagnosis = classifyHermesFailure({
    phase: 'execute',
    exitCode: 1,
    maxTurns: 24,
    errorEvent: { error: 'max_iterations_reached (24/24)' },
  });
  assert.equal(diagnosis.code, 'MAX_TURNS');
  assert.equal(diagnosis.resumable, true);
  assert.match(diagnosis.message, /техническую сессию/);
  assert.match(diagnosis.hint, /worktree/);
  assert.doesNotMatch(diagnosis.message, /Готового плана нет/);
  assert.match(diagnosis.hint, /без повторного одобрения/);
  assert.doesNotMatch(diagnosis.hint, /Повторите подготовку плана/);

  const planFailure = classifyHermesFailure({ phase: 'plan', exitCode: 1, maxTurns: 16 });
  assert.match(planFailure.message, /готового плана/i);
});
