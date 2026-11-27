import fsp from 'node:fs/promises';
import path from 'node:path';
import { ROOT, DATA_DIR, WORKSPACE_DIR, DOWNLOAD_DIR, downloadFile, ensureDir, slugify, sha256File, id } from './util.js';
import { extractArchive, findStaticRoot } from './archive.js';
import { buildLockMarkdown, DEFAULT_ALLOWED, DEFAULT_FORBIDDEN } from './lock.js';
function extFor(url, source) {
  if (/\.zip($|\?)/i.test(url)) return '.zip';
  if (source === 'github') return '.tar.gz';
  return '.zip';
}

async function locateProjectRoot(extracted) {
  const entries = await fsp.readdir(extracted, { withFileTypes: true });
  const dirs = entries.filter((e) => e.isDirectory());
  const files = entries.filter((e) => e.isFile());
  if (dirs.length === 1 && files.length === 0) return path.join(extracted, dirs[0].name);
  return extracted;
}

async function copyLicenseFiles(root, destDir) {
  ensureDir(destDir);
  const found = [];
  const queue = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift();
    let entries = [];
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.isFile() && /^(licen[cs]e|copying|notice|third[- ]party[- ]notices?)(\..*)?$/i.test(e.name)) {
        const target = path.join(destDir, `${path.basename(dir) === path.basename(root) ? '' : path.basename(dir) + '-'}${e.name}`);
        await fsp.copyFile(path.join(dir, e.name), target);
        found.push(target);
      }
      if (e.isDirectory() && depth < 2 && !['node_modules', '.git', 'vendor'].includes(e.name)) {
        queue.push({ dir: path.join(dir, e.name), depth: depth + 1 });
      }
    }
  }
  return found;
}

async function listHtmlFiles(dir) {
  const out = [];
  const queue = [dir];
  while (queue.length) {
    const cur = queue.shift();
    const entries = await fsp.readdir(cur, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (e.isDirectory() && !['node_modules', '.git', 'vendor', 'dist', 'build'].includes(e.name)) queue.push(path.join(cur, e.name));
      if (e.isFile() && /\.html?$/i.test(e.name)) out.push(path.join(cur, e.name));
    }
    if (out.length > 400) break;
  }
  return out;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function applyBrandAdaptation(siteRoot, candidate, project, log) {
  const brand = (candidate.name || '').trim();
  if (!brand || brand.length < 3) return { files: 0, skipped: 'нет названия бренда' };
  const htmlFiles = await listHtmlFiles(siteRoot);
  if (!htmlFiles.length) return { files: 0, skipped: 'нет HTML-файлов (фреймворк)' };
  const re = new RegExp(escapeRegExp(brand), 'gi');
  let changed = 0;
  for (const file of htmlFiles) {
    const html = await fsp.readFile(file, 'utf8');
    // Replace only visible text nodes, never href/src/class/style/script content.
    const next = html.replace(/(<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>)|>([^<]+)</g, (match, block, text) => {
      if (block) return block;
      return `>${text.replace(re, project.client || project.name)}<`;
    });
    if (next !== html) {
      await fsp.writeFile(file, next, 'utf8');
      changed += 1;
    }
  }
  log(`Бренд-адаптация (разрешена контрактом): «${brand}» → «${project.client || project.name}» в ${changed} HTML-файлах (только текст)`);
  return { files: changed };
}

function handoffMarkdown({ project, candidate, selection, build, lockPath }) {
  const missing = (candidate.missing || []).map((m) => `- ${m}`).join('\n') || '- нет';
  return `# HANDOFF — ${project.name}

Создано SAPUN Site Studio. Дата: ${new Date().toISOString()}.
Проект: \`${project.id}\` · Сборка: \`${build.id}\`

## Задача интегратору

Подготовить рабочий клиентский сайт на утверждённом бесплатном шаблоне **${candidate.name}**, сохранив визуальную композицию без самовольных изменений.

## Зафиксированный источник

- Repository / source: ${candidate.repo_url || candidate.raw?.detail_url || candidate.license_url || candidate.download_url}
- License: ${candidate.license} — ${selection.license_url || candidate.license_url}
- Pinned commit / artifact: \`${selection.pinned_commit || selection.version_pin}\`
- Локальная папка исходника: \`site/\`
- Контракт дизайна: \`${lockPath}\`

## Что уже есть в шаблоне (по данным исследования)

Страницы: ${(candidate.pages || []).join(', ') || 'не определены'}
Стек: ${candidate.stack || 'не определён'}

## Что нужно реализовать / подключить

${missing}

## Клиентские данные

- Бриф: ${project.brief_text}
- Тип сайта: ${project.brief.site_type_label}
- Бизнес: ${project.brief.business_type_label}
- Языки: ${(project.brief.languages || []).map((l) => l.label).join(', ')}
- Заполнить \`client-data.example.json\` реальными данными клиента.
- Заменить демо-фотографии на клиентские с сохранением пропорций.
- Подключить реальные функции: ${(project.brief.features || []).map((f) => f.label).join(', ')}.

## Запрещено

${DEFAULT_FORBIDDEN.map((f) => `- ${f}`).join('\n')}

## Разрешено

${(selection.allowed?.length ? selection.allowed : DEFAULT_ALLOWED).map((a) => `- ${a}`).join('\n')}

## Команды

\`\`\`bash
# Статический шаблон:
cd site && python3 -m http.server 4173
# Затем открыть http://127.0.0.1:4173/

# Если в site/ есть package.json (фреймворк):
cd site && npm install && npm run dev
\`\`\`

## Приёмка

1. Открыть реализованный сайт в браузере на 1440 и 390 px.
2. Сверить с эталонами из \`docs/template-reference/screenshots/\` по контракту TEMPLATE-LOCK.
3. Пройти пользовательский маршрут: главная → каталог → товар → корзина → оформление/резерв.
4. Проверить RU/EN/KA, длинные названия, пустые состояния и ошибки.
5. Вернуть \`MATCH | DEVIATION | BLOCKED\` с конкретными снимками. Не заявлять MATCH без реальной сверки.
`;
}

export async function buildWorkspace({ project, selection, log = () => {} }) {
  const candidate = selection.candidate;
  if (!candidate) throw new Error('В selection нет кандидата');
  const wsId = `${slugify(project.name)}-${id().slice(0, 6)}`;
  const ws = path.join(WORKSPACE_DIR, wsId);
  ensureDir(ws);
  log(`Рабочая папка: ${ws}`);

  const sourceUrl = candidate.repo_url && selection.pinned_commit
    ? `https://codeload.github.com/${candidate.source_key}/tar.gz/${selection.pinned_commit}`
    : candidate.download_url;
  if (!sourceUrl) throw new Error('Нет URL исходников для сборки');
  const archivePath = path.join(DOWNLOAD_DIR, `${wsId}${extFor(sourceUrl, candidate.source)}`);
  log(`Скачиваю закреплённый исходник: ${sourceUrl}`);
  const dl = await downloadFile(sourceUrl, archivePath, { timeout: 120000 });
  log(`Скачано ${(dl.bytes / 1024 / 1024).toFixed(1)} MB, sha256 ${dl.sha256}`);

  if (selection.version_pin?.startsWith('sha256:') && selection.version_pin.slice(7) !== dl.sha256) {
    throw new Error(`Версия источника изменилась после утверждения. Ожидался ${selection.version_pin}, получен sha256:${dl.sha256}. Сборка остановлена — требуется повторное утверждение.`);
  }

  const extracted = path.join(ws, '.extract');
  log('Распаковываю архив с проверкой путей');
  await extractArchive(archivePath, extracted, log);
  const root = await locateProjectRoot(extracted);
  const site = path.join(ws, 'site');
  await fsp.rm(site, { recursive: true, force: true });
  await fsp.rename(root, site);
  await fsp.rm(extracted, { recursive: true, force: true });

  const licenseFiles = await copyLicenseFiles(site, path.join(ws, 'THIRD-PARTY-LICENSES'));
  log(`Лицензионные файлы сохранены: ${licenseFiles.length}`);

  const brand = await applyBrandAdaptation(site, candidate, project, log);

  const refDir = ensureDir(path.join(ws, 'docs', 'template-reference', 'screenshots'));
  const manifest = [];
  for (const s of selection.screenshot_manifest || []) {
    if (!s.path) continue;
    const src = path.join(DATA_DIR, s.path);
    const exists = await fsp.access(src).then(() => true).catch(() => false);
    if (!exists) continue;
    const destName = `${s.page}-${s.width}.jpg`;
    await fsp.copyFile(src, path.join(refDir, destName));
    manifest.push({ ...s, local: `docs/template-reference/screenshots/${destName}` });
  }
  log(`Эталонных снимков скопировано: ${manifest.length}`);

  const buildId = id('bld');
  const lockMd = buildLockMarkdown({
    project,
    candidate,
    selection,
    screenshots: manifest,
    extraNotes: `Источник получен из закреплённого артефакта sha256:${dl.sha256}. Бренд-адаптация: ${brand.files} файлов.`,
  });
  const lockPath = path.join(ws, 'docs', 'template-reference', 'TEMPLATE-LOCK.md');
  ensureDir(path.dirname(lockPath));
  await fsp.writeFile(lockPath, lockMd, 'utf8');

  const licenseNotice = `# Third-party license notices\n\nTemplate: ${candidate.name}\nSource: ${candidate.repo_url || candidate.raw?.detail_url || candidate.download_url}\nLicense: ${candidate.license}\nLicense URL: ${selection.license_url || candidate.license_url}\nPinned: ${selection.pinned_commit || selection.version_pin}\nArtifact sha256: ${dl.sha256}\nRetrieved: ${new Date().toISOString()}\n\n${licenseFiles.length ? 'Original license files are preserved in this directory. Do not remove them.' : 'The upstream archive did not contain a separate LICENSE file. The license statement below is preserved from the template source page; keep this notice with the project.'}\n\n${candidate.raw?.license_paragraph ? `License statement (source page):\n\n${candidate.raw.license_paragraph}\n` : ''}`;
  ensureDir(path.join(ws, 'THIRD-PARTY-LICENSES'));
  await fsp.writeFile(path.join(ws, 'THIRD-PARTY-LICENSES', 'NOTICE.md'), licenseNotice, 'utf8');
  if (!licenseFiles.length) {
    await fsp.writeFile(path.join(ws, 'THIRD-PARTY-LICENSES', 'SOURCE-LICENSE.txt'),
      `${candidate.license}\n${selection.license_url || candidate.license_url}\n\n${candidate.raw?.license_paragraph || ''}\n`, 'utf8');
  }

  const clientData = {
    project: project.name,
    client: project.client || '',
    brand: { name: project.client || project.name, logo: 'assets/logo.svg (replace)' },
    contact: { phone: '', email: '', address: '' },
    languages: (project.brief.languages || []).map((l) => l.code),
    pages: project.brief.pages,
    features_to_connect: (project.brief.features || []).map((f) => f.key),
    media_policy: 'Заменить демо-фото клиентскими с теми же пропорциями; не менять композицию.',
  };
  await fsp.writeFile(path.join(ws, 'client-data.example.json'), JSON.stringify(clientData, null, 2), 'utf8');

  const projectMeta = {
    studio_project_id: project.id,
    studio_build_id: buildId,
    template: { name: candidate.name, source: candidate.repo_url || candidate.download_url, license: candidate.license, pinned: selection.pinned_commit || selection.version_pin },
    artifact_sha256: dl.sha256,
    created_at: new Date().toISOString(),
    lock: 'docs/template-reference/TEMPLATE-LOCK.md',
  };
  await fsp.writeFile(path.join(ws, 'PROJECT.json'), JSON.stringify(projectMeta, null, 2), 'utf8');

  const handoffPath = path.join(ws, 'HANDOFF.md');
  const handoff = handoffMarkdown({ project, candidate, selection, build: { id: buildId }, lockPath: 'docs/template-reference/TEMPLATE-LOCK.md' });
  await fsp.writeFile(handoffPath, handoff, 'utf8');

  await fsp.writeFile(path.join(ws, 'scripts', 'serve-site.sh'), '#!/bin/sh\ncd "$(dirname "$0")/.."\npython3 -m http.server 4173 --directory site\n', { mode: 0o755 }).catch(async () => {
    ensureDir(path.join(ws, 'scripts'));
    await fsp.writeFile(path.join(ws, 'scripts', 'serve-site.sh'), '#!/bin/sh\ncd "$(dirname "$0")/.."\npython3 -m http.server 4173 --directory site\n', { mode: 0o755 });
  });

  await fsp.writeFile(path.join(ws, 'README.md'), `# ${project.name}\n\nРабочая основа создана SAPUN Site Studio из утверждённого шаблона **${candidate.name}**.\n\n- Контракт дизайна: \`docs/template-reference/TEMPLATE-LOCK.md\`\n- Задание интегратору: \`HANDOFF.md\`\n- Исходник: \`site/\`\n- Лицензии: \`THIRD-PARTY-LICENSES/\`\n- Эталоны: \`docs/template-reference/screenshots/\`\n\nЗапуск: \`sh scripts/serve-site.sh\` → http://127.0.0.1:4173/\n`, 'utf8');

  const meta = {
    workspace: ws,
    site_dir: site,
    lock_path: lockPath,
    handoff_path: handoffPath,
    manifest,
    license_files: licenseFiles,
    artifact_sha256: dl.sha256,
    brand_adaptation: brand,
    static_root: await findStaticRoot(site),
  };
  return { buildId, workspacePath: ws, handoff, meta };
}
