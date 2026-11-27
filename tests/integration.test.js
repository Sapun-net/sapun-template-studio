import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sapun-studio-int-'));
process.env.STUDIO_DATA_DIR = tmp;

const { parseBrief } = await import('../src/brief.js');
const { templatemoAdapter } = await import('../src/search/adapters/templatemo.js');
const { githubAdapter } = await import('../src/search/adapters/github.js');
const { fetchText } = await import('../src/util.js');

test('TemplateMo: реальный поиск возвращает шаблон с страницей, лицензией и живым демо', { timeout: 120000 }, async () => {
  const brief = parseBrief('Интернет-магазин бытовой техники: каталог, карточки товаров, корзина.');
  const result = await templatemoAdapter.search(brief, { log: () => {} });
  assert.ok(result.candidates.length >= 1, 'no candidates');
  const withDemo = result.candidates.find((c) => c.demo_url && c.license_class === 'permissive');
  assert.ok(withDemo, 'no candidate with verified demo and permissive license');
  assert.ok(withDemo.pages.includes('home'));
  assert.ok(withDemo.license_url.startsWith('https://templatemo.com/'));
  const res = await fetchText(withDemo.demo_url, { timeout: 30000 });
  assert.equal(res.ok, true);
  assert.ok(res.text.length > 1000);
});

test('GitHub: реальный поиск возвращает репозиторий с лицензией и закреплённым commit', { timeout: 180000 }, async () => {
  const brief = parseBrief('Интернет-магазин электроники: каталог, карточки товаров, корзина.');
  const result = await githubAdapter.search(brief, { log: () => {} });
  assert.ok(result.candidates.length >= 1, `no GitHub candidates; errors: ${result.errors.join('; ')}`);
  const c = result.candidates.find((x) => /^[0-9a-f]{40}$/.test(x.pinned_commit) && x.license);
  assert.ok(c, 'no candidate with pinned commit and license');
  assert.ok(c.repo_url.startsWith('https://github.com/'));
  assert.ok(['permissive', 'weak-copyleft', 'strong-copyleft'].includes(c.license_class));
});

test('cleanup', () => {
  fs.rmSync(tmp, { recursive: true, force: true });
});
