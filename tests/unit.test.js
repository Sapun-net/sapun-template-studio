import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sapun-studio-test-'));
process.env.STUDIO_DATA_DIR = tmp;

const { parseBrief, scoreCandidate } = await import('../src/brief.js');
const db = await import('../src/db.js');
const { buildLockMarkdown } = await import('../src/lock.js');
const { classifyLicense } = await import('../src/search/adapters/github.js');
const { describeCandidatePreview, isStaticStack } = await import('../src/preview.js');
const { runSearch } = await import('../src/search/index.js');
const { extractArchive } = await import('../src/archive.js');
const { detectStack } = await import('../src/runtime.js');

const BRIEF = 'Нужен современный сайт магазина бытовой техники в Батуми. Каталог, поиск, фильтры, карточки, корзина, русский, английский и грузинский языки.';

test('brief: классифицирует e-commerce, функции и три языка', () => {
  const b = parseBrief(BRIEF);
  assert.equal(b.site_type, 'ecommerce');
  assert.equal(b.business_type, 'electronics');
  assert.deepEqual(b.languages.map((l) => l.code), ['ru', 'en', 'ka']);
  assert.ok(b.features.some((f) => f.key === 'cart'));
  assert.ok(b.features.some((f) => f.key === 'filters'));
  assert.ok(b.pages.includes('catalogue'));
  assert.ok(b.pages.includes('product'));
  assert.ok(b.constraints.some((c) => /бесплатн/i.test(c)));
});

test('brief: лендинг не превращается в магазин', () => {
  const b = parseBrief('Лендинг для SaaS-продукта: современный, минималистичный, с тарифами и формой заявки.');
  assert.notEqual(b.site_type, 'ecommerce');
  assert.ok(!b.features.some((f) => f.key === 'cart'));
});

test('license: разрешительные, copyleft и неизвестные лицензии различаются', () => {
  assert.equal(classifyLicense('MIT'), 'permissive');
  assert.equal(classifyLicense('Apache-2.0'), 'permissive');
  assert.equal(classifyLicense('MPL-2.0'), 'weak-copyleft');
  assert.equal(classifyLicense('AGPL-3.0'), 'strong-copyleft');
  assert.equal(classifyLicense('NOASSERTION'), 'unknown');
  assert.equal(classifyLicense(''), 'unknown');
});

test('scoring: полный бесплатный шаблон с демо и страницами выше пустого', () => {
  const b = parseBrief(BRIEF);
  const good = { name: 'electronics ecommerce shop', description: 'catalog cart', pages: ['home', 'catalogue', 'product', 'cart'], license_class: 'permissive', demo_url: 'https://example.com', detected: ['search', 'filters'], stars: 100, stack: 'Next.js' };
  const bad = { name: 'unknown', description: '', pages: ['home'], license_class: 'unknown', demo_url: '', detected: [], stars: 0 };
  assert.ok(scoreCandidate(good, b) > scoreCandidate(bad, b));
  assert.ok(scoreCandidate(good, b) > 40);
});

test('db: проект, кандидаты, снимки, утверждение и lock сохраняются после переоткрытия', () => {
  const project = db.createProject({ name: 'Test Shop', client: 'Test Client', briefText: BRIEF, brief: parseBrief(BRIEF) });
  assert.ok(project.id.startsWith('prj_'));

  const candidate = {
    source: 'templatemo', source_key: 'tm-999-demo', name: 'Demo Shop', description: 'free ecommerce template',
    demo_url: 'https://example.com/demo', download_url: 'https://example.com/demo.zip',
    license: 'TemplateMo Free License', license_url: 'https://example.com/license', license_class: 'permissive',
    stack: 'Static HTML', pages: ['home', 'catalogue', 'product'], missing: ['Корзина'], detected: ['catalogue', 'product'],
    score: 70, stars: 0, status: 'CODE_LICENSE_VERIFIED', raw: {},
  };
  const saved = db.upsertCandidates(project.id, [candidate]);
  assert.equal(saved.added, 1);
  const c = db.getCandidates(project.id)[0];
  db.saveScreenshots(c.id, [
    { page: 'home', width: 1440, path: 'media/test/home-1440.jpg', status: 'captured' },
    { page: 'home', width: 390, path: 'media/test/home-390.jpg', status: 'captured' },
  ]);
  db.updateCandidate(c.id, { status: 'VISUAL_VERIFIED' });

  const selection = db.saveSelection({
    projectId: project.id, candidateId: c.id, pinnedCommit: '', versionPin: 'sha256:abc',
    license: c.license, licenseUrl: c.license_url, screenshotManifest: db.getScreenshots(c.id),
    allowed: ['Заменить логотип'], notes: 'test',
  });
  const lockMd = buildLockMarkdown({ project, candidate: db.getCandidate(c.id), selection, screenshots: selection.screenshot_manifest });
  db.saveLock({ projectId: project.id, selectionId: selection.id, contentMd: lockMd });

  db.closeDb();
  const reopened = db.getProject(project.id);
  assert.equal(reopened.name, 'Test Shop');
  assert.equal(reopened.candidates.length, 1);
  assert.equal(reopened.candidates[0].status, 'OWNER_APPROVED');
  assert.equal(reopened.selection.version_pin, 'sha256:abc');
  assert.match(reopened.lock.content_md, /TEMPLATE LOCK/);
  assert.match(reopened.lock.content_md, /sha256:abc/);
  assert.match(reopened.lock.content_md, /Protected visual contract/);
  assert.match(reopened.lock.content_md, /Корзина/);

  const bundle = db.exportBundle(project.id);
  assert.equal(bundle.schema, 'sapun-site-studio/export/v1');
  assert.equal(bundle.selection.candidate_name, 'Demo Shop');
  assert.ok(bundle.lock.includes('TEMPLATE LOCK'));
  assert.equal(bundle.candidates.length, 1);
});

test('preview: главная готова только при наличии desktop и mobile снимков', () => {
  const c = {
    name: 'Demo', stack: 'Next.js', demo_url: 'https://example.com', raw: { demo_verified: true },
    screenshots: [
      { page: 'home', width: 1440, status: 'captured', path: 'home-1440.jpg' },
      { page: 'home', width: 390, status: 'captured', path: 'home-390.jpg' },
      { page: 'catalogue', width: 1440, status: 'captured', path: 'catalogue-1440.jpg' },
    ],
  };
  const ready = describeCandidatePreview(c);
  assert.equal(ready.ready, true);
  assert.equal(ready.site_url, 'https://example.com');
  assert.equal(ready.captured_count, 2);

  const noMobile = describeCandidatePreview({ ...c, screenshots: c.screenshots.slice(0, 1) });
  assert.equal(noMobile.ready, false);
  assert.equal(noMobile.kind, 'demo_pending');

  const noDemo = describeCandidatePreview({ name: 'QuickCart', stack: 'Next.js', demo_url: '', raw: {}, screenshots: [] });
  assert.equal(noDemo.ready, false);
  assert.equal(noDemo.kind, 'needs_local_build');
  assert.equal(isStaticStack('Static HTML + Bootstrap'), true);
  assert.equal(isStaticStack('PHP + Bootstrap'), false);
});

test('archive: отклоняет path traversal', async () => {
  const zip = path.join(tmp, 'evil.zip');
  const script = `import zipfile; z=zipfile.ZipFile(${JSON.stringify(zip)},'w'); z.writestr('../evil.txt','x'); z.close()`;
  const { execFileP } = await import('../src/util.js');
  await execFileP('python3', ['-c', script]);
  await assert.rejects(() => extractArchive(zip, path.join(tmp, 'out')), /небезопасный путь/);
});

test('search: ошибка одного источника не роняет остальные', async () => {
  const brief = parseBrief(BRIEF);
  const result = await runSearch(brief, {
    adapters: [
      { id: 'broken', label: 'Broken source', async search() { throw new Error('network down'); } },
      { id: 'working', label: 'Working source', async search() { return { candidates: [{ source: 'working', source_key: 'ok-1', name: 'Free ecommerce shop', description: 'catalog cart', repo_url: 'https://example.com/repo', demo_url: 'https://example.com', license: 'MIT', license_class: 'permissive', pages: ['home', 'catalogue', 'product'], missing: [], detected: ['catalogue'], score: 60, status: 'CODE_LICENSE_VERIFIED', raw: {} }], errors: [], meta: {} }; } },
    ],
  });
  assert.equal(result.sources.broken.status, 'error');
  assert.match(result.sources.broken.errors[0], /network down/);
  assert.equal(result.sources.working.status, 'ok');
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].name, 'Free ecommerce shop');
});

test('runtime: адаптеры распознают поддерживаемые стеки и честно отклоняют неизвестный', () => {
  const make = (name, files) => {
    const dir = fs.mkdtempSync(path.join(tmp, `stack-${name}-`));
    for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), content);
    return dir;
  };
  const next = make('next', { 'package.json': JSON.stringify({ dependencies: { next: '16.0.0' } }), 'package-lock.json': '{}' });
  assert.equal(detectStack(next).id, 'next');
  assert.equal(detectStack(next).install[0], 'ci');

  const vite = make('vite', { 'package.json': JSON.stringify({ devDependencies: { vite: '7.0.0' } }) });
  assert.equal(detectStack(vite).id, 'vite');
  assert.equal(detectStack(vite).install[0], 'install');

  const staticDir = make('static', { 'index.html': '<!doctype html><title>Demo</title>' });
  assert.equal(detectStack(staticDir).id, 'static');

  const unknown = make('unknown', { 'package.json': JSON.stringify({ scripts: { start: 'node index.js' } }) });
  const detected = detectStack(unknown);
  assert.equal(detected.supported, false);
  assert.match(detected.reason, /поддерживаемого|адаптер/i);
  assert.equal(detectStack(path.join(tmp, 'missing')).supported, false);
});

test('cleanup', () => {
  db.closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});
