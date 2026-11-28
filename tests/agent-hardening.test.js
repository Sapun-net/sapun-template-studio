import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { approvedPlanSteps, updatePlanSteps } from '../src/plan-tracking.js';
import { attemptUsage, runUsage } from '../src/agent-state.js';

const ktmPlan = fs.readFileSync(new URL('./fixtures/ktm-approved-plan.md', import.meta.url), 'utf8');
const listLines = ktmPlan.split('\n').filter((line) => /^\s*(?:[-*+]\s+(?:\[[ x]\]\s+)?|\d+[.)]\s+)\S/.test(line));

test('P2 plan: every list line of the saved KTM plan stays visible', () => {
  assert.equal(listLines.length, 65);
  const steps = approvedPlanSteps(ktmPlan);
  const shown = new Set(steps.map((step) => step.line));
  const lines = ktmPlan.split('\n');
  for (const [index, line] of lines.entries()) {
    if (listLines.includes(line)) assert.ok(shown.has(index + 1), `line ${index + 1} dropped: ${line.slice(0, 60)}`);
  }
  assert.ok(steps.length >= 65);
  assert.deepEqual(steps.map((step) => step.id), steps.map((_, index) => index + 1));
});

test('P2 plan: all five acceptance criteria are kept and never auto-completed', () => {
  const steps = approvedPlanSteps(ktmPlan);
  const criteria = steps.filter((step) => step.kind === 'criterion');
  assert.equal(criteria.length, 5);
  assert.match(criteria[4].label, /русской версии нет английских/);
  assert.ok(criteria.every((step) => step.state === 'manual'));
  const touched = updatePlanSteps(steps, { tool: 'terminal', test: true, command: 'npm run build', file: '', result: 'ok' }, ['src/lib/ktm-i18n.ts']);
  assert.ok(touched.filter((step) => step.kind === 'criterion').every((step) => step.state === 'manual'));
  assert.ok(touched.filter((step) => step.kind === 'constraint').every((step) => step.state === 'manual'));
});

test('P2 plan: unclassifiable items carry no completion status', () => {
  const steps = approvedPlanSteps('## Работы\n- Сделать красиво\n  - Вложенный пункт про `src/a/b.ts`\n- Запустить `npm test`');
  const byLabel = Object.fromEntries(steps.map((step) => [step.label, step]));
  assert.equal(byLabel['Сделать красиво'].state, 'manual');
  assert.equal(byLabel['Вложенный пункт про `src/a/b.ts`'].level, 1);
  assert.equal(byLabel['Вложенный пункт про `src/a/b.ts`'].state, 'pending');
  const done = updatePlanSteps(steps, { tool: 'terminal', test: true, command: 'npm test', file: '', result: 'ok' }, []);
  assert.equal(done.find((step) => step.label === 'Сделать красиво').state, 'manual');
  assert.equal(done.find((step) => step.label.startsWith('Запустить')).state, 'done');
});

test('P2 plan: long plans are not truncated at 50 items', () => {
  const plan = Array.from({ length: 120 }, (_, index) => `- Пункт ${index + 1}`).join('\n');
  assert.equal(approvedPlanSteps(plan).length, 120);
});

const attempt = (metrics) => ({ id: Math.random().toString(36), metrics });

test('P2 tokens: a confirmed receipt of 1100 beats lagging zero session counters', () => {
  const usage = attemptUsage(attempt({ calls: 0, input: 0, output: 0, receipt: { input: 1000, output: 100, total: 1100 } }));
  assert.equal(usage.tokens, 1100);
  assert.equal(usage.source, 'receipt');
});

test('P2 tokens: no confirmed data is null, never zero', () => {
  assert.equal(attemptUsage(attempt({ calls: 0, input: 0, output: 0 })).tokens, null);
  assert.equal(attemptUsage(attempt({})).tokens, null);
  assert.equal(runUsage({ usage: {} }, [attempt({})]).task.tokens, null);
});

test('P2 tokens: task total sums attempts once and reports partial confirmation', () => {
  // Attempts are newest first, as runView returns them.
  const attempts = [attempt({}), attempt({ input: 5, output: 5, receipt: { total: 300 } }), attempt({ input: 100, output: 20 })];
  const usage = runUsage({ usage: { total: 300 } }, attempts);
  assert.equal(usage.attempt.tokens, null);
  assert.equal(usage.task.tokens, 120 + 300);
  assert.equal(usage.task.partial, true);
  assert.equal(usage.task.confirmedAttempts, 2);
  // The run-level receipt is the same data as an attempt's receipt: it must not be added again.
  assert.equal(runUsage({ usage: { total: 300 } }, [attempts[1]]).task.tokens, 300);
});

test('P2 tokens: legacy runs without attempts fall back to the run receipt', () => {
  assert.deepEqual(runUsage({ usage: { total: 777 } }, []).task, {
    tokens: 777, source: 'legacy', confirmedAttempts: 0, attempts: 0, partial: false, cost: null });
});
