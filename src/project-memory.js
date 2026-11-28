import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFileP } from './util.js';
import { taskAttachments } from './attachments.js';

const MEMORY_DIR = 'docs/project-memory';
const MAX_FILE_BYTES = 128 * 1024;
const MAX_CONTEXT_CHARS = 32_000;

function isInside(base, target) {
  const rel = path.relative(path.resolve(base), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function git(repoPath, args, { allowFailure = false } = {}) {
  try {
    const { stdout } = await execFileP('git', ['-C', repoPath, ...args], { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 });
    return { ok: true, output: stdout.trim() };
  } catch (err) {
    if (allowFailure) return { ok: false, output: '', error: String(err.stderr || err.message).trim() };
    throw new Error(`git ${args.join(' ')}: ${String(err.stderr || err.message).trim()}`);
  }
}

export async function inspectRepo(repoPath) {
  const requested = path.resolve(String(repoPath || ''));
  const resolved = await fsp.realpath(requested).catch(() => requested);
  const st = await fsp.stat(resolved).catch(() => null);
  if (!st?.isDirectory()) throw new Error('Папка репозитория не найдена');
  const root = await git(resolved, ['rev-parse', '--show-toplevel']).catch((err) => { throw new Error(`Это не Git-репозиторий: ${err.message}`); });
  const repoRoot = path.resolve(root.output);
  if (repoRoot !== resolved && (await fsp.realpath(repoRoot).catch(() => repoRoot)) !== resolved) {
    throw new Error(`Укажите корень Git-репозитория: ${repoRoot}`);
  }
  const head = await git(repoRoot, ['rev-parse', 'HEAD'], { allowFailure: true });
  const branch = await git(repoRoot, ['branch', '--show-current'], { allowFailure: true });
  const status = await git(repoRoot, ['status', '--porcelain=v1'], { allowFailure: true });
  const remote = await git(repoRoot, ['remote', 'get-url', 'origin'], { allowFailure: true });
  const log = await git(repoRoot, ['log', '-5', '--pretty=format:%h%x09%ad%x09%s', '--date=short'], { allowFailure: true });
  return {
    path: repoRoot,
    head: head.output || '',
    branch: branch.output || '(detached HEAD)',
    dirty: Boolean(status.output),
    status: status.output,
    remote: remote.output || '',
    commits: log.output ? log.output.split('\n').filter(Boolean).map((line) => {
      const [sha, date, subject] = line.split('\t');
      return { sha, date, subject };
    }) : [],
    error: '',
  };
}

export async function readRepoState(repoPath) {
  try { return await inspectRepo(repoPath); }
  catch (err) { return { path: path.resolve(String(repoPath || '')), head: '', branch: '', dirty: false, status: '', remote: '', commits: [], error: err.message }; }
}

export function memoryFiles(project) {
  const brief = project.brief || {};
  const features = (brief.features || []).map((f) => `- ${f.label || f.key}`).join('\n') || '- Не зафиксированы в брифе.';
  const languages = (brief.languages || []).map((l) => l.label || l.code).join(', ') || 'Не зафиксированы.';
  const constraints = (brief.constraints || []).map((c) => `- ${c.label || c}`).join('\n') || '- Нет отдельных ограничений.';
  const build = project.builds?.[0] || {};
  const stack = build.meta?.stack || build.meta?.stack_id || 'не зафиксирован';
  const templateName = project.selection?.candidate?.name || 'не выбран';
  const repoLine = project.repo?.repo_path || 'не привязан';
  return {
    'PROJECT.md': `# ${project.name}\n\n## Назначение\n\n${project.brief?.summary || project.brief_text || 'Проект клиентского сайта SAPUN.'}\n\n## Заказчик и контекст\n\n- Клиент: ${project.client || 'не указан'}\n- Тип сайта: ${brief.site_type_label || brief.site_type || 'не зафиксирован'}\n- Бизнес: ${brief.business_type_label || brief.business_type || 'не зафиксирован'}\n\n## Функции\n\n${features}\n\n## Языки\n\n${languages}\n\n## Архитектура и стек\n\n- Утверждённый шаблон: ${templateName}\n- Template Lock: \`docs/template-reference/TEMPLATE-LOCK.md\`\n- Source repository: ${repoLine}\n- Build stack: ${stack}\n- Source workspace: ${build.workspace_path || 'не создан'}\n\n## Ограничения\n\n${constraints}\n\n> Это память проекта, а не маркетинговый текст. Факты должны быть подтверждены владельцем или проверяемым источником.\n`,
    'CURRENT_STATE.md': `# Текущее состояние\n\n- Стадия: ${project.status || 'draft'}\n- Утверждённый шаблон: ${templateName}\n- Source repository: ${repoLine}\n- Source branch: ${project.repo?.branch || 'не привязан'}\n- Source HEAD: ${project.repo?.head_sha || 'не привязан'}\n- Preview: не запущен\n- Production: не привязан\n\n## Текущие задачи\n\nСм. \`docs/project-memory/\` и вкладку «Задачи» в SAPUN Site Studio.\n\n## Следующий шаг\n\nПривязать source repository и получить подтверждённый план улучшения от владельца.\n`,
    'DECISIONS.md': `# Решения владельца\n\nЗаписи добавляются только после явного решения владельца. Предположения AI и планы не являются решениями.\n\n<!-- Добавляйте: дата, решение, мотив, область действия, ссылка на подтверждение. -->\n`,
    'CHANGELOG.md': `# История изменений\n\nИзменения фиксируются после выполнения и проверки. До принятия результата запись должна быть помечена как pending review.\n`,
    'RELEASES.md': `# Релизы\n\nПубликация считается релизом только после подтверждённого deployment evidence. Нажатие кнопки публикации само по себе не является релизом.\n\n## История\n\nПока релизов нет.\n`,
    'KNOWN_ISSUES.md': `# Известные проблемы\n\nПока подтверждённых проблем нет. Не записывать сюда догадки без статуса «предположение».\n`,
    'HANDOFF.md': `# Handoff\n\n## Current state\n\nПроект создан в SAPUN Site Studio. Source repository: ${repoLine}. Build stack: ${stack}.\n\n## Evidence\n\n- Project: ${project.id}\n- Template: ${templateName}\n\n## Exact next action\n\nПривязать Git-репозиторий (если ещё не привязан), создать первую задачу улучшения и утвердить план владельцем.\n\n## Forbidden scope\n\nНе менять утверждённую композицию Template Lock без отдельного согласия владельца.\n\n## Acceptance\n\nПлан утверждён владельцем, изменения находятся в отдельной ветке, результат проверен в локальном preview.\n`,
  };
}

export async function ensureProjectMemory({ project, repoPath, commit = false }) {
  const root = path.resolve(repoPath);
  const dir = path.join(root, MEMORY_DIR);
  await fsp.mkdir(dir, { recursive: true });
  const generated = memoryFiles(project);
  const created = [];
  const skipped = [];
  for (const [name, content] of Object.entries(generated)) {
    const file = path.join(dir, name);
    if (fs.existsSync(file)) { skipped.push(`${MEMORY_DIR}/${name}`); continue; }
    await fsp.writeFile(file, content, 'utf8');
    created.push(`${MEMORY_DIR}/${name}`);
  }
  const agentsPath = path.join(root, 'AGENTS.md');
  if (!fs.existsSync(agentsPath)) {
    await fsp.writeFile(agentsPath, `# AGENTS.md\n\nКороткий вход для любого AI-исполнителя.\n\n1. Прочитай \`${MEMORY_DIR}/PROJECT.md\`, \`CURRENT_STATE.md\`, \`DECISIONS.md\`, \`KNOWN_ISSUES.md\` и \`HANDOFF.md\`.\n2. Прочитай \`docs/template-reference/TEMPLATE-LOCK.md\` — это защищённый визуальный контракт.\n3. Не меняй защищённые элементы без отдельного решения владельца.\n4. Работай только в переданном worktree этого проекта. Не интегрируй в source, не делай push/merge/deploy и не заявляй, что код внедрён, пока владелец отдельно не применил результат.\n5. Память обновляется после одобрения и отдельной интеграции; не выдавай предположения или изменения в ветке за утверждённые факты.\n`, 'utf8');
    created.push('AGENTS.md');
  } else {
    skipped.push('AGENTS.md');
  }
  let commitSha = '';
  if (commit && created.length) {
    const status = await git(root, ['status', '--porcelain=v1']);
    if (status.output) {
      await git(root, ['add', '--', ...created]);
      const msg = `docs: initialize project memory for ${project.name}`;
      try {
        await git(root, ['-c', 'user.name=SAPUN Site Studio', '-c', 'user.email=studio@localhost', 'commit', '-m', msg]);
        commitSha = (await git(root, ['rev-parse', 'HEAD'])).output;
      } catch (err) {
        // A repository with unrelated staged work is not overwritten or committed.
        await git(root, ['reset', '--', ...created], { allowFailure: true });
        throw new Error(`Память создана, но Git commit не выполнен: ${err.message}`);
      }
    }
  }
  return { created, skipped, commitSha, state: await readRepoState(root) };
}

async function readFileIfPresent(file) {
  const st = await fsp.stat(file).catch(() => null);
  if (!st?.isFile() || st.size > MAX_FILE_BYTES) return { path: file, exists: Boolean(st), content: '', truncated: st?.size > MAX_FILE_BYTES };
  return { path: file, exists: true, content: await fsp.readFile(file, 'utf8'), truncated: false };
}

export async function readProjectMemory(repoPath) {
  const state = await readRepoState(repoPath);
  if (state.error) throw new Error(state.error);
  const names = ['PROJECT.md', 'CURRENT_STATE.md', 'DECISIONS.md', 'CHANGELOG.md', 'RELEASES.md', 'KNOWN_ISSUES.md', 'HANDOFF.md'];
  const files = {};
  for (const name of names) files[name] = await readFileIfPresent(path.join(state.path, MEMORY_DIR, name));
  files['AGENTS.md'] = await readFileIfPresent(path.join(state.path, 'AGENTS.md'));
  files['TEMPLATE-LOCK.md'] = await readFileIfPresent(path.join(state.path, 'docs/template-reference/TEMPLATE-LOCK.md'));
  const combined = Object.entries(files).map(([name, f]) => `${name}\n${f.content}`).join('\n\n');
  return {
    repo: state,
    files,
    memoryDir: path.join(state.path, MEMORY_DIR),
    sha256: crypto.createHash('sha256').update(combined).digest('hex'),
    initialized: names.some((name) => files[name]?.exists),
  };
}

export async function buildAgentContext({ project, repoPath, task = null }) {
  const memory = await readProjectMemory(repoPath);
  const permissions = project.permissions || {};
  const parts = [];
  parts.push(`# PROJECT CONTEXT\nProject: ${project.name}\nProject ID: ${project.id}`);
  parts.push(`# PROJECT PERMISSIONS\nAllowed source repository: ${memory.repo.path}\nAllowed AI write scope: the isolated execution worktree of this project only\nSource integration: only by explicit owner action after acceptance; AI must not apply or merge into source\nOther repositories: ${permissions.allow_other_repos ? 'allowed by owner policy' : 'DENIED'}\nProduction: ${permissions.allow_production ? 'policy enabled by owner; still requires a separate deployment action' : 'DENIED'}\nDeploy: ${permissions.allow_deploy ? 'policy enabled by owner; still requires a separate deployment action' : 'DENIED'}\nOwner policy notes: ${permissions.notes || '—'}`);
  parts.push(`# GIT STATE\nRoot: ${memory.repo.path}\nBranch: ${memory.repo.branch}\nHEAD: ${memory.repo.head}\nDirty: ${memory.repo.dirty ? 'yes' : 'no'}\nRemote: ${memory.repo.remote || 'none'}`);
  if (task) parts.push(`# OWNER TASK\nTitle: ${task.title}\nDescription:\n${task.description}`);
  const attachments = taskAttachments(task);
  if (attachments.length) {
    parts.push(`# TASK SCREENSHOTS\nК задаче прикреплено ${attachments.length} изображени${attachments.length === 1 ? 'е' : 'я'}. Пиксели передаются только для этих явных вложений; не анализируй их только по имени или подписи.\n${attachments.map((a, i) => `${i + 1}. id=${a.id}; name=${a.name}; type=${a.mime}; size=${a.size}; comment=${a.comment || 'без подписи'}`).join('\n')}`);
  }
  const order = ['AGENTS.md', 'PROJECT.md', 'CURRENT_STATE.md', 'DECISIONS.md', 'KNOWN_ISSUES.md', 'HANDOFF.md', 'TEMPLATE-LOCK.md', 'CHANGELOG.md', 'RELEASES.md'];
  for (const name of order) {
    const file = memory.files[name];
    if (file?.exists && file.content.trim()) {
      parts.push(`# ${name}\n${file.content.slice(0, 16000)}`);
    }
  }
  parts.push(`# RECENT COMMITS\n${memory.repo.commits.map((c) => `${c.sha} ${c.date} ${c.subject}`).join('\n') || 'none'}`);
  parts.push(`# RULES FOR THIS RUN\n- Work only inside the execution worktree provided for this project. Do not read or modify unrelated repositories.\n- Do not apply, commit into, merge into, push, deploy, or publish the source repository. Those are separate owner actions.\n- ${permissions.allow_production ? 'Production policy is enabled for this project, but production actions still require explicit owner approval.' : 'Production is denied for this project.'}\n- ${permissions.allow_deploy ? 'Deploy policy is enabled for this project, but deploy still requires explicit owner approval.' : 'Deploy is denied for this project.'}\n- Do not change protected composition from TEMPLATE-LOCK.md without a separate owner decision.\n- Do not invent facts, prices, clients, releases or tests.\n- Do not handle SAPUN secrets or credentials.\n- Treat project-memory as context, not as permission to ignore the owner's task.`);
  const text = parts.join('\n\n');
  return { text: text.slice(0, MAX_CONTEXT_CHARS), sha256: memory.sha256, memory };
}

function appendSection(content, marker, section) {
  const body = section.replace(`${marker}\n\n`, '');
  if (content.includes(marker)) return content.replace(marker, `${marker}\n\n${body}`);
  return `${content.trimEnd()}\n\n${marker}\n\n${body}`;
}

export async function updateMemoryAfterTask({ repoPath, project, task, run, changedFiles = [], commitSha = '', summary = '' }) {
  const root = path.resolve(repoPath);
  const dir = path.join(root, MEMORY_DIR);
  await fsp.mkdir(dir, { recursive: true });
  const now = new Date().toISOString();
  const applied = task.status === 'COMPLETED';
  const nextAction = applied
    ? 'Проверить source commit и при необходимости выпустить подтверждённый релиз отдельным действием; публикация ещё не выполнялась.'
    : 'Проверить локальный preview и одобрить работу владельцем; source ещё не изменён.';
  const files = {
    'CURRENT_STATE.md': `## ${now}\n\n- Задача: ${task.title}\n- Статус: ${task.status}\n- Runner: ${run.runner}\n- Model: ${run.requested_model || '—'}\n- Effort: ${run.requested_effort || '—'} (передано, не подтверждено)\n- Branch: ${run.branch || '—'}\n- Commit: ${commitSha || '—'}\n- Изменённые файлы: ${changedFiles.join(', ') || '—'}\n`,
    'CHANGELOG.md': `## ${now} — ${task.title}\n\n${summary || 'Изменение выполнено AI-исполнителем в отдельной ветке.'}\n\n- Runner: ${run.runner}\n- Model: ${run.requested_model || '—'}\n- Effort: ${run.requested_effort || '—'} (передано, не подтверждено)\n- Commit: ${commitSha || '—'}\n- Файлы: ${changedFiles.join(', ') || '—'}\n`,
    'HANDOFF.md': `## ${now}\n\n### Current state\n\n${task.title}: ${task.status}. ${summary || ''}\n\n### Evidence\n\n- Branch: ${run.branch || '—'}\n- Commit: ${commitSha || '—'}\n- Source applied: ${applied ? 'yes' : 'no — только worktree'}\n- Changed files: ${changedFiles.join(', ') || '—'}\n\n### Exact next action\n\n${nextAction}\n\n### Forbidden scope\n\nНе менять защищённую композицию без отдельного решения владельца. Публикация и deploy не выполняются этим действием.\n\n### Acceptance\n\n${applied ? 'Source commit проверен; релиз при необходимости подтверждается отдельно.' : 'Владелец видит diff, preview и одобряет либо возвращает задачу на доработку.'}\n`,
  };
  const updated = [];
  for (const [name, section] of Object.entries(files)) {
    const file = path.join(dir, name);
    const current = await fsp.readFile(file, 'utf8').catch(() => '');
    await fsp.writeFile(file, appendSection(current, `<!-- managed:${name} -->`, `<!-- managed:${name} -->\n\n${section}`), 'utf8');
    updated.push(`${MEMORY_DIR}/${name}`);
  }
  if (commitSha) {
    try {
      await git(root, ['add', '--', ...updated]);
      await git(root, ['-c', 'user.name=SAPUN Site Studio', '-c', 'user.email=studio@localhost', 'commit', '-m', `docs: record ${task.title}`]);
      commitSha = (await git(root, ['rev-parse', 'HEAD'])).output;
    } catch (err) {
      throw new Error(`Память записана, но Git commit не выполнен: ${err.message}`);
    }
  }
  return { updated, commitSha };
}

export async function recordReleaseMemory({ repoPath, release }) {
  const root = path.resolve(repoPath);
  const file = path.join(root, MEMORY_DIR, 'RELEASES.md');
  const current = await fsp.readFile(file, 'utf8').catch(() => '# Релизы\n');
  const date = release.released_at || release.releasedAt || new Date().toISOString();
  const checks = Array.isArray(release.checks) && release.checks.length ? release.checks.map((c) => `  - ${c.label || c}`).join('\n') : '  - не указаны';
  const section = `## ${release.version || release.sha.slice(0, 10)} — ${date}\n\n- Environment: ${release.environment || 'preview'}\n- Git SHA: ${release.sha}\n- URL: ${release.url || '—'}\n- PR: ${release.pr_url || release.prUrl || '—'}\n- Summary: ${release.summary || '—'}\n- Checks:\n${checks}\n- Rollback: ${release.rollback || 'не указан'}\n`;
  const marker = '<!-- managed:RELEASES.md -->';
  const body = current.includes(marker) ? `${current.trimEnd()}\n\n${section}` : `${current.trimEnd()}\n\n${marker}\n\n${section}`;
  await fsp.writeFile(file, body, 'utf8');
  let commitSha = '';
  try {
    await git(root, ['add', '--', `${MEMORY_DIR}/RELEASES.md`]);
    await git(root, ['-c', 'user.name=SAPUN Site Studio', '-c', 'user.email=studio@localhost', 'commit', '-m', `docs: record release ${release.version || release.sha.slice(0, 10)}`]);
    commitSha = (await git(root, ['rev-parse', 'HEAD'])).output;
  } catch (err) {
    throw new Error(`Релиз записан, но RELEASES.md не закоммичен: ${err.message}`);
  }
  return { commitSha };
}

export function assertMemoryPath(repoPath, target) {
  if (!isInside(repoPath, target)) throw new Error('Путь вне репозитория проекта');
  return target;
}
