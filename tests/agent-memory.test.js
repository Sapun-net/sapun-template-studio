import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sapun-agent-test-'));
process.env.STUDIO_DATA_DIR = path.join(tmp, 'data');
const db = await import('../src/db.js');
const memory = await import('../src/project-memory.js');
const { createWorktree, createPlanSandbox, removePlanSandbox, statusWorktree, commitWorktree, integrateWorktree } = await import('../src/worktree.js');
const { startWorktreePreview, stopWorktreePreview } = await import('../src/worktree-preview.js');
const { validateSelection, validateVisionSelection, assertVisionEvidence } = await import('../src/agent-runner.js');

function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

function makeRepo() {
  const repo = fs.mkdtempSync(path.join(tmp, 'site-'));
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.name', 'Studio Test');
  git(repo, 'config', 'user.email', 'studio-test@example.com');
  fs.writeFileSync(path.join(repo, 'index.html'), '<!doctype html><title>Test</title><h1>Before</h1>');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'initial');
  return repo;
}

test('agent: capability validation never silently substitutes a model or effort', () => {
  const discovery = {
    connected: true, executable: '/fake/hermes', version: 'test',
    models: [{ id: 'deepseek-flash', efforts: ['low', 'high', 'max'] }],
  };
  assert.equal(validateSelection(discovery, { model: 'deepseek-flash', effort: 'high' }).id, 'deepseek-flash');
  assert.throws(() => validateSelection(discovery, { model: 'deepseek-v4-pro', effort: 'high' }), /не найдена/);
  assert.throws(() => validateSelection(discovery, { model: 'deepseek-flash', effort: 'medium' }), /не поддерживается/);
  assert.throws(() => validateSelection({ ...discovery, connected: false, error: 'Hermes недоступен' }, { model: 'deepseek-flash', effort: 'high' }), /недоступен/i);
});

test('agent: attachments require a genuinely vision-capable model', () => {
  const discovery = {
    connected: true,
    models: [
      { id: 'deepseek-flash', efforts: ['low'], supports_vision: true },
      { id: 'deepseek-v4-pro', efforts: ['low'], supports_vision: false },
    ],
  };
  assert.equal(validateVisionSelection(discovery, { model: 'deepseek-flash', attachmentCount: 2 }).id, 'deepseek-flash');
  assert.throws(
    () => validateVisionSelection(discovery, { model: 'deepseek-v4-pro', attachmentCount: 2 }),
    /не поддерживает изображения/i,
  );
  assert.equal(validateVisionSelection(discovery, { model: 'deepseek-v4-pro', attachmentCount: 0 }).id, 'deepseek-v4-pro');
});

test('agent: plan is rejected unless every screenshot has a successful vision result', () => {
  const paths = ['/tmp/a.png', '/tmp/b.png'];
  assert.doesNotThrow(() => assertVisionEvidence({ images: { analyzedPaths: paths } }, paths));
  assert.throws(
    () => assertVisionEvidence({ images: { analyzedPaths: [paths[0]] } }, paths),
    /имитацию визуального анализа/i,
  );
  assert.throws(
    () => assertVisionEvidence({ images: { analyzedPaths: [] } }, [paths[0]]),
    /План отклонён/i,
  );
  assert.doesNotThrow(() => assertVisionEvidence({ images: {} }, []));
});

test('agent: context uses bound repo permissions, not a hardcoded KTM ban', async () => {
  const repo = makeRepo();
  const project = db.createProject({
    name: 'Arbitrary Client Site', client: 'Owner', briefText: 'Произвольный проект для проверки разрешений привязанного репозитория.',
    brief: { summary: 'Произвольный проект' },
  });
  const state = await memory.inspectRepo(repo);
  db.saveProjectRepo({ projectId: project.id, repoPath: repo, branch: state.branch, headSha: state.head });
  await memory.ensureProjectMemory({ project: db.getProject(project.id), repoPath: repo, commit: true });
  const task = { title: 'Safe change', description: 'Only this project' };
  let context = await memory.buildAgentContext({ project: db.getProject(project.id), repoPath: repo, task });
  assert.match(context.text, /# PROJECT PERMISSIONS/);
  assert.ok(context.text.includes(`Allowed source repository: ${state.path}`));
  assert.match(context.text, /Other repositories: DENIED/);
  assert.match(context.text, /Production: DENIED/);
  assert.match(context.text, /Deploy: DENIED/);
  assert.doesNotMatch(context.text, /KTM/);

  db.saveProjectPermissions(project.id, { allow_production: true, allow_deploy: true, allow_other_repos: true });
  context = await memory.buildAgentContext({ project: db.getProject(project.id), repoPath: repo, task });
  assert.match(context.text, /Other repositories: allowed by owner policy/);
  assert.match(context.text, /Production: policy enabled by owner/);
  assert.match(context.text, /Deploy: policy enabled by owner/);
});

test('agent: project memory is written to Git, survives a new context and records review history', async () => {
  const repo = makeRepo();
  const project = db.createProject({
    name: 'Memory Test', client: 'Internal', briefText: 'Тестовый сайт для проверки памяти проекта и AI-задач.',
    brief: { summary: 'Тестовый сайт', constraints: [{ label: 'Не менять шапку' }] },
  });
  const state = await memory.inspectRepo(repo);
  db.saveProjectRepo({ projectId: project.id, repoPath: repo, remoteUrl: state.remote, branch: state.branch, headSha: state.head, status: 'linked' });

  const initialized = await memory.ensureProjectMemory({ project, repoPath: repo, commit: true });
  assert.ok(initialized.created.includes('docs/project-memory/PROJECT.md'));
  assert.ok(fs.existsSync(path.join(repo, 'docs/project-memory/DECISIONS.md')));
  assert.ok(git(repo, 'log', '-1', '--pretty=%s').includes('initialize project memory'));

  const context = await memory.buildAgentContext({ project, repoPath: repo, task: { title: 'T', description: 'Improve it' } });
  assert.match(context.text, /Memory Test/);
  assert.match(context.text, /DECISIONS.md/);
  assert.match(context.text, /Do not change protected composition/);

  const updated = await memory.updateMemoryAfterTask({
    repoPath: repo, project, task: { title: 'Review task', status: 'REVIEW' },
    run: { runner: 'hermes', requested_model: 'deepseek-flash', requested_effort: 'high', branch: 'studio/test', commit_sha: 'abc123' },
    changedFiles: ['index.html'], commitSha: 'abc123', summary: 'Changed title only',
  });
  assert.ok(updated.updated.includes('docs/project-memory/CHANGELOG.md'));
  assert.match(fs.readFileSync(path.join(repo, 'docs/project-memory/CURRENT_STATE.md'), 'utf8'), /Review task/);
  assert.match(fs.readFileSync(path.join(repo, 'docs/project-memory/CHANGELOG.md'), 'utf8'), /Changed title only/);
});

test('agent: PLAN ONLY uses an isolated snapshot and leaves source unchanged', async () => {
  const repo = makeRepo();
  const base = git(repo, 'rev-parse', 'HEAD');
  const sandbox = await createPlanSandbox({ repoPath: repo, plansDir: path.join(tmp, 'data', 'plan-worktrees'), runId: 'run_plan_test' });
  fs.writeFileSync(path.join(sandbox.path, 'index.html'), '<!doctype html><title>Plan touched</title>');
  assert.equal(git(repo, 'rev-parse', 'HEAD'), base);
  assert.equal(git(repo, 'status', '--porcelain'), '');
  await removePlanSandbox({ repoPath: repo, path: sandbox.path });
  assert.equal(fs.existsSync(sandbox.path), false);
});

test('agent: owner integration applies code from the reviewed worktree to source', async () => {
  const repo = makeRepo();
  const base = git(repo, 'rev-parse', 'HEAD');
  const wt = await createWorktree({ repoPath: repo, taskId: 'tsk_integration', title: 'Integration', worktreesDir: path.join(tmp, 'data', 'worktrees') });
  fs.writeFileSync(path.join(wt.worktree, 'index.html'), '<!doctype html><title>Integrated</title><h1>Applied</h1>');
  const committed = await commitWorktree(wt.worktree, 'studio: integrated change', wt.baseHead);
  const integrated = await integrateWorktree({
    repoPath: repo, worktree: wt.worktree, commitSha: committed.commitSha,
    baseHead: base, files: committed.changedFiles, message: 'studio: owner integration test',
  });
  assert.equal(git(repo, 'rev-parse', 'HEAD'), integrated.appliedSha);
  assert.notEqual(integrated.appliedSha, base);
  assert.match(fs.readFileSync(path.join(repo, 'index.html'), 'utf8'), /Applied/);
  assert.equal(git(repo, 'status', '--porcelain'), '');
});

test('agent: integration rejects stale AI result when source HEAD moved and leaves files untouched', async () => {
  const repo = makeRepo();
  const base = git(repo, 'rev-parse', 'HEAD');
  const wt = await createWorktree({ repoPath: repo, taskId: 'tsk_stale', title: 'Stale integration', worktreesDir: path.join(tmp, 'data', 'worktrees') });
  fs.writeFileSync(path.join(wt.worktree, 'index.html'), '<!doctype html><title>Stale AI</title><h1>Old result</h1>');
  const committed = await commitWorktree(wt.worktree, 'studio: stale change', wt.baseHead);

  fs.writeFileSync(path.join(repo, 'newer.html'), '<!doctype html><title>Newer source</title>');
  git(repo, 'add', 'newer.html');
  git(repo, 'commit', '-qm', 'newer source change');
  const newerHead = git(repo, 'rev-parse', 'HEAD');
  const indexBefore = fs.readFileSync(path.join(repo, 'index.html'), 'utf8');

  await assert.rejects(
    () => integrateWorktree({
      repoPath: repo, worktree: wt.worktree, commitSha: committed.commitSha,
      baseHead: base, files: committed.changedFiles, message: 'studio: must not apply',
    }),
    /Source HEAD изменился/i,
  );
  assert.equal(git(repo, 'rev-parse', 'HEAD'), newerHead);
  assert.equal(fs.readFileSync(path.join(repo, 'index.html'), 'utf8'), indexBefore);
  assert.equal(git(repo, 'status', '--porcelain'), '');
});

test('agent: execution branch is a worktree and changes are committed there', async () => {
  const repo = makeRepo();
  const base = git(repo, 'rev-parse', 'HEAD');
  const wt = await createWorktree({ repoPath: repo, taskId: 'tsk_test', title: 'Test improvement', worktreesDir: path.join(tmp, 'data', 'worktrees') });
  assert.notEqual(wt.worktree, repo);
  assert.equal(wt.baseHead, base);
  fs.writeFileSync(path.join(wt.worktree, 'index.html'), '<!doctype html><title>Test</title><h1>After</h1>');
  const dirty = await statusWorktree(wt.worktree, wt.baseHead);
  assert.ok(dirty.files.some((f) => f.path === 'index.html'));
  const committed = await commitWorktree(wt.worktree, 'studio: test', wt.baseHead);
  assert.ok(committed.commitSha);
  assert.notEqual(committed.commitSha, base);
  assert.ok(committed.changedFiles.some((f) => f.path === 'index.html'));
  assert.equal(git(repo, 'rev-parse', 'HEAD'), base, 'source branch must remain untouched');

  const preview = await startWorktreePreview({ runId: 'run_preview_test', worktree: wt.worktree });
  try {
    assert.match(preview.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const res = await fetch(preview.url);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /After/);
  } finally {
    await stopWorktreePreview('run_preview_test');
  }
});
