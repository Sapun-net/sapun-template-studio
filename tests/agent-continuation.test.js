import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileP } from '../src/util.js';
import { executeWithHermes, planWithHermes } from '../src/agent-runner.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sapun-continuation-test-'));

async function makeRepo(name) {
  const repo = path.join(tmp, name);
  await fs.promises.mkdir(repo, { recursive: true });
  await execFileP('git', ['init', '-q', repo]);
  await execFileP('git', ['-C', repo, 'config', 'user.email', 'studio@example.test']);
  await execFileP('git', ['-C', repo, 'config', 'user.name', 'Studio Test']);
  await fs.promises.writeFile(path.join(repo, 'base.txt'), 'base\n');
  await execFileP('git', ['-C', repo, 'add', 'base.txt']);
  await execFileP('git', ['-C', repo, 'commit', '-qm', 'base']);
  const head = (await execFileP('git', ['-C', repo, 'rev-parse', 'HEAD'])).stdout.trim();
  return { repo, head };
}

function discoveryFor(binary) {
  return {
    id: 'hermes', connected: true, executable: binary,
    models: [{ id: 'fake-model', efforts: ['low'], supports_vision: true }],
    efforts: { low: { id: 'low' } },
  };
}

function fakeHermes(name, { failFirst = true, changeWorktree = true, failAll = false } = {}) {
  const binary = path.join(tmp, `${name}.js`);
  const state = path.join(tmp, `${name}-state.json`);
  const argsFile = path.join(tmp, `${name}-args.json`);
  fs.writeFileSync(state, '0');
  fs.writeFileSync(argsFile, '[]');
  const script = `#!/usr/bin/env node
const fs = require('node:fs');
const stateFile = ${JSON.stringify(state)};
const argsFile = ${JSON.stringify(argsFile)};
const n = Number(fs.readFileSync(stateFile, 'utf8')) + 1;
fs.writeFileSync(stateFile, String(n));
const args = process.argv.slice(2);
const old = JSON.parse(fs.readFileSync(argsFile, 'utf8'));
fs.writeFileSync(argsFile, JSON.stringify([...old, args]));
if ((n === 1 && ${failFirst ? 'true' : 'false'}) || ${failAll ? 'true' : 'false'}) {
  if (${changeWorktree ? 'true' : 'false'}) fs.writeFileSync(process.cwd() + '/first.txt', 'first\\n');
  for (let i = 0; i < 30; i++) {
    process.stdout.write(JSON.stringify({ type: 'tool_use', name: 'read_file', input: { path: 'base.txt' } }) + '\\n');
  }
  process.stdout.write(JSON.stringify({ type: 'result', error: 'max_iterations_reached (500/500)', exit_code: 1 }) + '\\n');
  process.exitCode = 1;
} else {
  if (${changeWorktree ? 'true' : 'false'}) fs.writeFileSync(process.cwd() + '/second.txt', 'second\\n');
  process.stdout.write(JSON.stringify({ type: 'text', text: 'продолжение завершено' }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'result', text: 'продолжение завершено', exit_code: 0 }) + '\\n');
}
`;
  fs.writeFileSync(binary, script, { mode: 0o755 });
  return { binary, state, argsFile };
}

function readArgs(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8')).flat();
}

function fakeSequence(name, steps) {
  const binary = path.join(tmp, `${name}.js`);
  const state = path.join(tmp, `${name}-state.json`);
  const argsFile = path.join(tmp, `${name}-args.json`);
  const promptsFile = path.join(tmp, `${name}-prompts.json`);
  fs.writeFileSync(state, '0');
  fs.writeFileSync(argsFile, '[]');
  fs.writeFileSync(promptsFile, '[]');
  const script = `#!/usr/bin/env node
const fs = require('node:fs');
const stateFile = ${JSON.stringify(state)};
const argsFile = ${JSON.stringify(argsFile)};
const promptsFile = ${JSON.stringify(promptsFile)};
const steps = ${JSON.stringify(steps)};
const n = Number(fs.readFileSync(stateFile, 'utf8')) + 1;
fs.writeFileSync(stateFile, String(n));
const args = process.argv.slice(2);
const old = JSON.parse(fs.readFileSync(argsFile, 'utf8'));
fs.writeFileSync(argsFile, JSON.stringify([...old, args]));
const queryFile = args[args.indexOf('--query-file') + 1];
const prompts = JSON.parse(fs.readFileSync(promptsFile, 'utf8'));
prompts.push(fs.readFileSync(queryFile, 'utf8'));
fs.writeFileSync(promptsFile, JSON.stringify(prompts));
const step = steps[Math.min(n - 1, steps.length - 1)];
if (step.action) {
  process.stdout.write(JSON.stringify(step.action) + '\\n');
}
if (step.result) {
  process.stdout.write(JSON.stringify(step.result) + '\\n');
}
if (step.text) {
  process.stdout.write(JSON.stringify({ type: 'text', text: step.text }) + '\\n');
}
process.stdout.write(JSON.stringify({ type: 'result', text: step.finalText || step.text || '', error: step.fail ? 'max_iterations_reached (500/500)' : undefined, exit_code: step.fail ? 1 : 0 }) + '\\n');
process.exitCode = step.fail ? 1 : 0;
`;
  fs.writeFileSync(binary, script, { mode: 0o755 });
  return { binary, state, argsFile, promptsFile };
}

function readPrompts(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

test('executeWithHermes continues in the same worktree across a technical session limit', async () => {
  const { repo, head } = await makeRepo('continuation');
  const fake = fakeHermes('continuing');
  const result = await executeWithHermes({
    discovery: discoveryFor(fake.binary), model: 'fake-model', effort: 'low',
    context: 'ctx', task: { title: 'task', description: 'do it' }, plan: 'plan',
    worktree: repo, baseHead: head, runId: 'run-continuation', onLog: () => {},
  });
  assert.equal(result.sessions, 2);
  assert.equal(fs.existsSync(path.join(repo, 'first.txt')), true);
  assert.equal(fs.existsSync(path.join(repo, 'second.txt')), true);
  const args = readArgs(fake.argsFile);
  assert.ok(args.includes('--in'), 'worktree cwd must be passed explicitly');
  assert.equal(args[args.indexOf('--in') + 1], repo, 'the continuation must stay in the same worktree');
  assert.ok(!args.includes('--max-turns'), 'Studio must not impose a max-turns limit');
  assert.ok(!args.includes('--run-budget'), 'Studio must not impose a run budget');
  assert.equal(fs.readFileSync(fake.state, 'utf8'), '2');
});

test('executeWithHermes keeps useful read-only sessions and hands off their context', async () => {
  const { repo, head } = await makeRepo('read-only-progress');
  const fake = fakeSequence('read-only', [
    {
      action: { type: 'tool_use', name: 'read_file', input: { path: 'src/a.ts' } },
      result: { type: 'tool_result', name: 'read_file', output: 'A' },
      text: 'Изучил a.ts; осталось проверить b.ts.',
      fail: true,
    },
    {
      action: { type: 'tool_use', name: 'read_file', input: { path: 'src/b.ts' } },
      result: { type: 'tool_result', name: 'read_file', output: 'B' },
      text: 'Изучил b.ts; выполнил проверку.',
      fail: true,
    },
    {
      action: { type: 'tool_use', name: 'terminal', input: { command: 'npm test' } },
      result: { type: 'tool_result', name: 'terminal', output: 'tests passed' },
      text: 'Анализ завершён; файлы не требовали изменений.',
      fail: false,
    },
  ]);
  const result = await executeWithHermes({
    discovery: discoveryFor(fake.binary), model: 'fake-model', effort: 'low',
    context: 'ctx', task: { title: 'task', description: 'do it' }, plan: 'plan',
    worktree: repo, baseHead: head, runId: 'run-read-only', onLog: () => {},
  });
  assert.equal(result.sessions, 3, 'useful read-only sessions must not trigger a loop');
  const prompts = readPrompts(fake.promptsFile);
  assert.match(prompts[1], /HANDOFF CHECKPOINT/);
  assert.match(prompts[1], /Изучил a\.ts/);
  assert.match(prompts[1], /read_file: src\/a\.ts/);
  assert.match(prompts[2], /Изучил b\.ts/);
});

test('planWithHermes continues planning in the same snapshot and carries the plan checkpoint', async () => {
  const { repo } = await makeRepo('plan-continuation');
  const fake = fakeSequence('plan-sessions', [
    {
      action: { type: 'tool_use', name: 'read_file', input: { path: 'src/a.ts' } },
      result: { type: 'tool_result', name: 'read_file', output: 'A' },
      text: 'Изучил a.ts; осталось проверить b.ts.',
      fail: true,
    },
    {
      action: { type: 'tool_use', name: 'read_file', input: { path: 'src/b.ts' } },
      result: { type: 'tool_result', name: 'read_file', output: 'B' },
      text: 'План: 1. Цель и границы\n2. Файлы и изменения\nPLAN_ONLY',
      fail: false,
    },
  ]);
  const result = await planWithHermes({
    discovery: discoveryFor(fake.binary), model: 'fake-model', effort: 'low',
    context: 'ctx', task: { title: 'task', description: 'do it' },
    repoPath: repo, planDir: repo, runId: 'run-plan-continuation', onLog: () => {},
  });
  assert.equal(result.sessions, 2);
  assert.match(result.text, /PLAN_ONLY/);
  const prompts = readPrompts(fake.promptsFile);
  assert.match(prompts[1], /HANDOFF CHECKPOINT/);
  assert.match(prompts[1], /Изучил a\.ts/);
  assert.match(prompts[1], /read_file: src\/a\.ts/);
  assert.equal(fs.readFileSync(fake.state, 'utf8'), '2');
});

test('executeWithHermes stops only on repeated identical no-progress attempts', async () => {
  const { repo, head } = await makeRepo('loop');
  const fake = fakeHermes('looping', { changeWorktree: false, failAll: true });
  let failure;
  try {
    await executeWithHermes({
      discovery: discoveryFor(fake.binary), model: 'fake-model', effort: 'low',
      context: 'ctx', task: { title: 'task', description: 'do it' }, plan: 'plan',
      worktree: repo, baseHead: head, runId: 'run-loop', onLog: () => {},
    });
  } catch (err) {
    failure = err;
  }
  assert.ok(failure);
  assert.equal(failure.code, 'LOOP_DETECTED');
  assert.equal(fs.readFileSync(fake.state, 'utf8'), '3', 'must stop after repeated identical no-progress attempts, not after two useful sessions');
  assert.match(failure.message, /зацикливан/i);
});

test('Studio runner source has no task duration or max-turn caps', () => {
  const source = fs.readFileSync(new URL('../src/agent-runner.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /8 \* 60 \* 1000|20 \* 60 \* 1000/);
  assert.doesNotMatch(source, /const timer = setTimeout/);
});
