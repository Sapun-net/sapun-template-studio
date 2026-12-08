// Preview orchestration: the sandbox does the work, the studio only records it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { prepareSource, buildInSandbox, runInSandbox, stopSandbox, sandboxAvailable, cloneVolume, syncToVolume, buildInVolume, volumeOf } from './sandbox.js';
import { scanAppSlots, applyAppSlots } from './app-slots.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DATA = process.env.STUDIO_DATA_DIR ? path.join(process.env.STUDIO_DATA_DIR, 'media') : path.join(ROOT, 'data', 'media');
const PREVIEWS = path.join(DATA, 'previews');

export { sandboxAvailable };

export async function buildPreview(id, zipUrl, { browser } = {}) {
  const check = sandboxAvailable();
  if (!check.ok) throw new Error(`Изолированная среда недоступна: ${check.reason}. Сборка на Mac запрещена.`);

  const appDir = await prepareSource(id, zipUrl);
  const build = await buildInSandbox(id, appDir);
  const run = await runInSandbox(id, { framework: build.framework, volume: build.volume, scripts: build.scripts });

  const shots = {};
  if (browser) {
    const page = await browser.newPage();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto(run.url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
      await page.waitForTimeout(2500);
      const name = `preview-${id}-${width}.png`;
      await page.screenshot({ path: path.join(PREVIEWS, name), fullPage: false });
      shots[width === 1440 ? 'desktop' : 'mobile'] = `/media/previews/${name}`;
    }
    await page.close();
  }

  const rec = {
    id,
    dir: appDir,
    framework: build.framework,
    volume: build.volume,
    port: run.port,
    url: run.url,
    container: run.container,
    containerName: run.containerName,
    sandboxed: true,
    runtime: check.runtime,
    builtAt: new Date().toISOString(),
    steps: build.steps,
    shots,
  };
  fs.writeFileSync(path.join(PREVIEWS, `${id}.json`), JSON.stringify(rec, null, 2) + '\n');
  return rec;
}

export function stopPreview(id) {
  return stopSandbox(id);
}

export function listPreviews() {
  if (!fs.existsSync(PREVIEWS)) return [];
  return fs.readdirSync(PREVIEWS)
    .filter((f) => f.endsWith('.json') && !f.startsWith('preview-'))
    .map((f) => { try { return JSON.parse(fs.readFileSync(path.join(PREVIEWS, f), 'utf8')); } catch { return null; } })
    .filter(Boolean);
}

/* ---------------- composition of an approved app template ---------------- */

function detectFramework(appDir) {
  const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const framework = deps.next ? 'next' : deps.astro ? 'astro' : deps.vite ? 'vite' : deps.react ? 'react' : 'node';
  return { framework, hasBuild: Boolean(pkg.scripts?.build), scripts: pkg.scripts || {} };
}

export async function composeApp(id, content) {
  const frozenFile = path.join(ROOT, 'library', 'approved', `discovered-${id}.json`);
  if (!fs.existsSync(frozenFile)) throw new Error('Шаблон не утверждён — сборка возможна только из утверждённой версии');
  const frozen = JSON.parse(fs.readFileSync(frozenFile, 'utf8'));
  if (frozen.kind !== 'app') throw new Error('Это статический шаблон — используйте сборку статической версии');
  if (!frozen.reusable) throw new Error('Шаблон доступен только для предпросмотра: явные слоты не найдены');
  const preview = JSON.parse(fs.readFileSync(path.join(PREVIEWS, `${id}.json`), 'utf8'));
  // Собираем из замороженного снимка исходников, а не из рабочей копии.
  const srcDir = path.join(ROOT, 'library', 'approved', `source-${id}`);
  if (!fs.existsSync(srcDir)) throw new Error('Нет утверждённого снимка исходников — утвердите шаблон заново');

  const key = crypto.createHash('sha256').update(JSON.stringify(content || {})).digest('hex').slice(0, 12);
  const buildId = `c-${id}-${key}`;
  const destDir = path.join(PREVIEWS, id, `composed-${key}`);
  fs.rmSync(destDir, { recursive: true, force: true });
  const applied = applyAppSlots(srcDir, destDir, frozen.slots || [], content || {});
  if (!applied.length) throw new Error('Ни один слот не применён — проверьте ключи содержания');

  // Копируем кэш зависимостей исходной сборки, затем накладываем изменённые файлы.
  const sourceVolume = preview.volume || volumeOf(id);
  const composeVolume = volumeOf(buildId);
  const clone = await cloneVolume(sourceVolume, composeVolume);
  if (clone.code !== 0) throw new Error(`Не удалось склонировать окружение: ${clone.out.slice(-300)}`);
  const sync = await syncToVolume(composeVolume, destDir, { keepModules: true });
  if (sync.code !== 0) throw new Error(`Не удалось наложить изменённые файлы: ${sync.out.slice(-300)}`);
  const info = detectFramework(destDir);
  if (info.hasBuild) await buildInVolume(composeVolume);
  const run = await runInSandbox(buildId, { framework: info.framework, volume: composeVolume, scripts: info.scripts });
  const rec = { id: buildId, sourceId: id, key, applied: applied.length, slots: (frozen.slots || []).length, volume: composeVolume, url: run.url, port: run.port, container: run.container, builtAt: new Date().toISOString() };
  fs.writeFileSync(path.join(PREVIEWS, `${buildId}.json`), JSON.stringify(rec, null, 2) + '\n');
  return { ...rec, absoluteUrl: run.url, appliedSlots: applied.map((a) => ({ file: a.file, kind: a.kind, was: a.was, now: a.now })) };
}

export { scanAppSlots };
