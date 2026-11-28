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
const { createWorktree, statusWorktree, commitWorktree } = await import('../src/worktree.js');
const { startWorktreePreview, stopWorktreePreview } = await import('../src/worktree-preview.js');
const { validateSelection } = await import('../src/agent-runner.js');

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
