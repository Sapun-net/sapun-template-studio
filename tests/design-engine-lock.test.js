import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The lock is the product guarantee: approved builds may only use components
 * whose files still match the owner's approval, and the shared tokens/styles
 * count as part of that approval.
 */

const brandSlug = 'testbrand';
// do not import util.js statically: DATA_DIR must be resolved after STUDIO_DATA_DIR is set
const brandDir = fileURLToPath(new URL(`../library/${brandSlug}`, import.meta.url));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'de-lock-'));
process.env.STUDIO_DATA_DIR = dataDir;

function writeFixture() {
  fs.mkdirSync(path.join(brandDir, 'sections', 'demo'), { recursive: true });
  fs.writeFileSync(path.join(brandDir, 'brand.json'), JSON.stringify({
    slug: brandSlug, name: 'Test Brand', version: 1,
    tokens: { measure: 640 }, thresholds: {}, intent: {}, source: {},
  }, null, 2));
  fs.writeFileSync(path.join(brandDir, 'base.css'), '.demo { color: #111; }\n');
  fs.writeFileSync(path.join(brandDir, 'sections', 'demo', 'section.json'), JSON.stringify({
    slug: 'demo', kind: 'section', version: 1, title: 'Demo',
    slots: { heading: { required: true, max_lines: 2 } },
    adaptations: [{ id: 'default', min: 0 }], fallbacks: [], locales: ['ru'],
    example: { heading: 'Заголовок' },
  }, null, 2));
  fs.writeFileSync(path.join(brandDir, 'sections', 'demo', 'section.html'), '<section data-pattern="demo"><h2 data-slot="heading">{{heading}}</h2></section>\n');
  fs.writeFileSync(path.join(brandDir, 'sections', 'demo', 'section.css'), '.demo { padding: 24px; }\n');
}

const cleanup = () => {
  fs.rmSync(brandDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
};

test('approved build requires locked components and locked shared styles', async (t) => {
  writeFixture();
  t.after(cleanup);

  const { syncBrandLibrary, approveItem, verifyLibrary, approvedPatternSlugs, ensureBrandShareLocked } = await import('../src/engine/library.js');

  const synced = syncBrandLibrary(brandSlug);
  ensureBrandShareLocked(brandSlug);
  const item = synced.items[0];
  assert.equal(item.status, 'draft');

  const before = approvedPatternSlugs(brandSlug);
  assert.equal(before.ok, false);
  assert.match(before.reason, /Нет утверждённых/);

  approveItem(item.id, { kind: 'test' });
  const testOnly = approvedPatternSlugs(brandSlug);
  assert.equal(testOnly.ok, false, 'a test approval must not unlock the approved build');
  assert.match(testOnly.reason, /тестов/i);

  approveItem(item.id, { kind: 'owner' });
  const after = approvedPatternSlugs(brandSlug);
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.deepEqual(after.slugs, ['demo']);

  const verification = verifyLibrary(brandSlug);
  assert.equal(verification.shared.ok, true);
  assert.equal(verification.items[0].ok, true);
});

test('changing shared tokens after approval invalidates the approved build', async (t) => {
  writeFixture();
  t.after(cleanup);

  const { syncBrandLibrary, approveItem, verifyLibrary, approvedPatternSlugs } = await import('../src/engine/library.js');
  const synced = syncBrandLibrary(brandSlug);
  approveItem(synced.items[0].id, { kind: 'owner' });

  fs.writeFileSync(path.join(brandDir, 'base.css'), '.demo { color: #f00; }\n');

  const verification = verifyLibrary(brandSlug);
  assert.equal(verification.shared.ok, false);
  assert.match(verification.shared.problems.map((p) => p.file).join(' '), /base\.css/);
  assert.equal(approvedPatternSlugs(brandSlug).ok, false);
});

test('changing a locked component is detected and blocks approval', async (t) => {
  writeFixture();
  t.after(cleanup);

  const { syncBrandLibrary, approveItem, verifyLibrary, approvedPatternSlugs } = await import('../src/engine/library.js');
  const synced = syncBrandLibrary(brandSlug);
  approveItem(synced.items[0].id, { kind: 'owner' });

  fs.writeFileSync(path.join(brandDir, 'sections', 'demo', 'section.css'), '.demo { padding: 99px; }\n');

  const verification = verifyLibrary(brandSlug);
  const demo = verification.items.find((i) => i.item === 'demo');
  assert.equal(demo.ok, false);
  assert.match(demo.problems.map((p) => `${p.file}:${p.problem}`).join(' '), /section\.css:изменён/);
  assert.deepEqual(approvedPatternSlugs(brandSlug).slugs, []);
});
