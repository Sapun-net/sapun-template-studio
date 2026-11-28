import { chromium } from 'playwright-core';
import { execFile, spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const REPO = process.cwd();
const PROJECT = 'prj_fef7eec2676abc7a';
const ACME = 'cnd_73ef9e45a5ed9976';
const GOCART = 'cnd_617b0d9735fe4728';
const PORT = 4317;
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(REPO, 'docs/pilot');

function run(cmd, args) {
  return new Promise((resolve, reject) => execFile(cmd, args, { cwd: REPO }, (err, stdout, stderr) => {
    if (err) reject(new Error(`${cmd}: ${stderr || err.message}`));
    else resolve(stdout);
  }));
}

async function waitHealth() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('изолированный сервер не запустился');
}

const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'sapun-selection-'));
const dataDir = path.join(temp, 'data');
let child;
let browser;
let errors = [];

try {
  await fsp.mkdir(dataDir, { recursive: true });
  await run('sqlite3', [path.join(REPO, 'data/studio.db'), `.backup '${path.join(dataDir, 'studio.db')}'`]);
  await fsp.symlink(path.join(REPO, 'data/media'), path.join(dataDir, 'media'), 'dir');

  child = spawn(process.execPath, ['src/server.js'], {
    cwd: REPO,
    env: { ...process.env, PORT: String(PORT), STUDIO_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (d) => process.stderr.write(d));
  await waitHealth();

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'ru-RU' });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${BASE}/#/p/${PROJECT}/templates`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForSelector('#ready-gallery .tcard');

  const acme = page.locator('#ready-gallery .tcard', { has: page.locator('h3', { hasText: 'Acme — enterprise commerce' }) });
  await acme.locator('[data-select]').click();
  await page.waitForSelector('.selection-modal');
  await page.waitForTimeout(250);
  assert.equal(await page.locator('.selection-modal h2').first().innerText(), 'Выбрать этот шаблон?');
  assert.equal(await page.locator('.selection-name').innerText(), 'Acme — enterprise commerce');
  assert.equal(await page.locator('.selection-modal a', { hasText: 'Открыть сайт' }).getAttribute('href'), 'https://next-enterprise-commerce.vercel.app/');
  assert.equal(await page.locator('.selection-modal a', { hasText: 'Исходный код' }).getAttribute('href'), 'https://github.com/Blazity/enterprise-commerce');
  assert.equal(await page.locator('#confirm-approve').innerText(), 'Подтвердить выбор');
  assert.equal(await page.locator('#cancel-approve').innerText(), 'Отмена');
  await page.screenshot({ path: path.join(OUT, 'selection-01-confirm.png') });

  await page.fill('#approve-notes', 'Приёмка: выбор владельца в изолированной копии проекта.');
  await page.click('#confirm-approve');
  await page.waitForURL(new RegExp(`/p/${PROJECT}/lock$`), { timeout: 30000 });
  await page.waitForTimeout(500);
  const lockText = await page.locator('main').innerText();
  assert.match(lockText, /Выбран и утверждён: Acme — enterprise commerce/i);
  assert.match(await page.locator('#build-btn').innerText(), /Подготовить проект/);
  await page.screenshot({ path: path.join(OUT, 'selection-02-approved.png') });

  const saved = await page.evaluate(async (pid) => (await (await fetch(`/api/projects/${pid}`)).json()).project, PROJECT);
  assert.equal(saved.selection.candidate_id, ACME);
  assert.ok(saved.lock?.content_md?.includes('TEMPLATE LOCK'));

  await page.goto(`${BASE}/#/p/${PROJECT}/templates`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForSelector('.approved-banner');
  assert.match(await page.locator('.approved-banner h2').innerText(), /Выбран и утверждён: Acme — enterprise commerce/);
  await page.screenshot({ path: path.join(OUT, 'selection-03-gallery-approved.png') });

  const gocart = page.locator('#ready-gallery .tcard', { has: page.locator('h3', { hasText: 'GoCart — gadget store' }) });
  await gocart.locator('[data-viewer-open].btn-accent').click();
  await page.waitForSelector('.viewer');
  assert.equal(await page.locator('[data-viewer-select]').innerText(), 'Выбрать этот шаблон');
  await page.locator('[data-viewer-select]').click();
  await page.waitForSelector('.selection-modal');
  assert.equal(await page.locator('.selection-name').innerText(), 'GoCart — gadget store');
  await page.locator('#cancel-approve').click();
  assert.equal(await page.locator('.viewer').count(), 1, 'отмена должна вернуть в просмотрщик');
  await page.locator('[data-viewer-close]').click();
  await page.waitForSelector('#ready-gallery');

  assert.equal(errors.length, 0, `console errors: ${errors.join(' | ')}`);
  console.log('PASS: card select, confirm modal, approve + Template Lock, approved status and next-step CTA; viewer select cancel returns to viewer.');
  await ctx.close();
} finally {
  await browser?.close().catch(() => {});
  child?.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 400));
  await fsp.rm(temp, { recursive: true, force: true }).catch(() => {});
}
