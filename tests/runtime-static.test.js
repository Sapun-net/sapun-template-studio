import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sapun-runtime-static-'));
process.env.STUDIO_DATA_DIR = tmp;

const db = await import('../src/db.js');
const { startRuntime, stopRuntime } = await import('../src/runtime.js');

test('runtime: статический HTML запускается, отдаёт страницу и останавливается', async () => {
  const site = path.join(tmp, 'site');
  fs.mkdirSync(site, { recursive: true });
  fs.writeFileSync(path.join(site, 'index.html'), '<!doctype html><title>Static demo</title><h1>Static works</h1>');

  const brief = { site_type: 'landing', business_type: 'demo', features: [], pages: ['home'], languages: [], raw: '' };
  const project = db.createProject({ name: 'Static Runtime Test', client: '', briefText: 'static', brief });
  db.upsertCandidates(project.id, [{
    source: 'curated', source_key: 'static-runtime-test', name: 'Static Runtime Test', description: '',
    demo_url: '', download_url: 'https://example.com/static.zip', license: 'MIT', license_url: '',
    license_class: 'permissive', stack: 'Static HTML', pages: ['home'], missing: [], detected: [], score: 10, stars: 0,
    status: 'CODE_LICENSE_VERIFIED', raw: {},
  }]);
  const candidate = db.getCandidates(project.id)[0];
  const selection = db.saveSelection({
    projectId: project.id, candidateId: candidate.id, pinnedCommit: '', versionPin: 'sha256:test',
    license: 'MIT', licenseUrl: '', screenshotManifest: [], allowed: [], notes: 'runtime test',
  });
  const build = db.saveBuild({
    projectId: project.id, selectionId: selection.id, workspacePath: tmp, status: 'READY', handoffMd: '',
    meta: { site_dir: site, runtime_dir: site, static_root: true },
  });

  const runtime = await startRuntime(build, { authorized: true });
  assert.equal(runtime.status, 'RUNNING');
  assert.match(runtime.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  const res = await fetch(runtime.url);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Static works/);

  const stopped = await stopRuntime(build);
  assert.equal(stopped.status, 'STOPPED');
  await assert.rejects(() => fetch(runtime.url, { signal: AbortSignal.timeout(2500) }));

  db.closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});
