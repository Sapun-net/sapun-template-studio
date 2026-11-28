import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { planProtectedConflicts, classifyPatch, isProtectedPath, sha256, protectedPromptSection } from '../src/protected-files.js';

const ktmPlan = fs.readFileSync(new URL('./fixtures/ktm-approved-plan.md', import.meta.url), 'utf8');
const lock = fs.readFileSync(new URL('./fixtures/ktm-template-lock.md', import.meta.url), 'utf8');
const hermesDiff = fs.readFileSync(new URL('./fixtures/ktm-lock-hermes.diff', import.meta.url), 'utf8');

test('protected paths: the lock and the reference folder, nothing else', () => {
  assert.ok(isProtectedPath('docs/template-reference/TEMPLATE-LOCK.md'));
  assert.ok(isProtectedPath('docs/template-reference/screenshots/home-1440.png'));
  assert.ok(isProtectedPath('TEMPLATE-LOCK.md'));
  assert.ok(!isProtectedPath('docs/project-memory/CURRENT_STATE.md'));
  assert.ok(!isProtectedPath('src/app/page.tsx'));
});

test('plan: the KTM plan is flagged before approval for its write requests to the lock', () => {
  const conflicts = planProtectedConflicts(ktmPlan);
  assert.ok(conflicts.length >= 1, 'the contradiction must be visible before approval');
  assert.ok(conflicts.some((item) => item.intent === 'deviation_log' && item.path.endsWith('TEMPLATE-LOCK.md')));
});

test('plan: reading or forbidding changes is not a conflict', () => {
  assert.deepEqual(planProtectedConflicts('- Прочитать `docs/template-reference/TEMPLATE-LOCK.md`\n- Не менять TEMPLATE-LOCK.md\n- Изменить `src/a.ts`'), []);
  assert.equal(planProtectedConflicts('- Внести запись в `docs/template-reference/TEMPLATE-LOCK.md`').length, 1);
});

test('classification: the exact Hermes change for KTM is a deviation-log entry, not a rule change', () => {
  assert.equal(classifyPatch(lock, hermesDiff), 'deviation_log');
});

test('classification: editing a protected rule is a rule change', () => {
  const index = lock.split('\n').findIndex((line) => /^#/.test(line) && !/отклонен/i.test(line));
  const lines = lock.split('\n');
  const edited = [...lines];
  edited[index + 2] = edited[index + 2] + ' (изменено)';
  // Build a unified diff by hand for one changed line outside the deviation ledger.
  const patch = `@@ -${index + 3},1 +${index + 3},1 @@\n-${lines[index + 2]}\n+${edited[index + 2]}\n`;
  assert.equal(classifyPatch(lock, patch), 'rule_change');
  assert.equal(classifyPatch(null, '@@ -0,0 +1 @@\n+x\n'), 'rule_change');
});

test('approval is bound to the exact patch hash', () => {
  assert.equal(sha256(hermesDiff).length, 64);
  assert.notEqual(sha256(hermesDiff), sha256(hermesDiff + ' '));
});

test('agent prompt: protected files are read-only and outrank the plan', () => {
  const text = protectedPromptSection();
  assert.match(text, /TEMPLATE-LOCK\.md/);
  assert.match(text, /важнее плана/);
});
