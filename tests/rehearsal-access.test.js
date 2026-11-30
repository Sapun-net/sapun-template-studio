import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { rehearsalAccess } from '../src/rehearsal-access.js';

test('closed rehearsal authenticates project reads and rejects mutation, preview and cross-origin requests', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-guard-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const secret = randomBytes(32).toString('hex');
  const passwordFile = path.join(dir, 'owner');
  fs.writeFileSync(passwordFile, secret, { mode: 0o600 });
  const env = {
    STUDIO_REHEARSAL_ORIGIN: 'https://studio.example.test',
    STUDIO_REHEARSAL_PASSWORD_FILE: passwordFile,
    STUDIO_DATA_DIR: dir,
  };
  const guard = rehearsalAccess(env, '127.0.0.1');
  const authorization = 'Basic ' + Buffer.from('owner:' + secret).toString('base64');
  const response = { fields: new Map(), setHeader(key, value) { this.fields.set(key, value); } };
  const status = (url, headers = {}, method = 'GET') =>
    guard({ headers: { host: 'studio.example.test', authorization, ...headers }, method }, response, url);
  for (const pathname of ['/', '/api/health', '/api/projects/prj_1/agent', '/api/projects/prj_1/agent/runs/run_2',
    '/api/projects/prj_1/tasks/tsk_1/attachments/att_3', '/media/prj_1/screenshot.png']) {
    assert.equal(status(pathname), 0);
    assert.equal(status(pathname, { authorization: '' }), 401);
  }
  assert.match(response.fields.get('WWW-Authenticate'), /^Basic /);
  assert.equal(status('/', { authorization: 'Basic invalid' }), 401);
  assert.equal(status('/', { host: 'other.test' }), 421);
  assert.equal(status('/', { origin: 'https://other.test' }), 403);
  assert.equal(status('/', { 'sec-fetch-site': 'cross-site' }), 403);
  assert.equal(status('/api/projects', {}, 'POST'), 405);
  for (const pathname of ['/site/build_1', '/media/get.html', '/media/../studio.db',
    '/api/projects/prj_1/agent/discover', '/api/projects/prj_1/runtime']) {
    assert.equal(status(pathname), 403);
  }
  assert.throws(() => rehearsalAccess(env, '0.0.0.0'));
  assert.throws(() => rehearsalAccess({ ...env, STUDIO_REHEARSAL_ORIGIN: 'http://studio.example.test' }, '127.0.0.1'));
  fs.chmodSync(passwordFile, 0o644);
  assert.throws(() => rehearsalAccess(env, '127.0.0.1'));
});
