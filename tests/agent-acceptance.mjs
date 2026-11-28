import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';

const STUDIO = process.env.STUDIO_URL || 'http://127.0.0.1:4130';
const PROJECT = process.env.STUDIO_PROJECT || 'prj_e5ac9a5e2ad6a845';
const OUT = path.join(process.cwd(), 'docs/pilot/agent');
await fsp.mkdir(OUT, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1100 }, locale: 'ru-RU' });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/favicon/i.test(m.text())) errors.push(`console: ${m.text()}`); });

const title = `Проверка AI ${new Date().toISOString().slice(11, 16)}`;

try {
  await page.goto(`${STUDIO}/#/p/${PROJECT}/tasks`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForSelector('#task-create-form', { timeout: 30000 });
  await page.fill('#task-create-form input[name="title"]', title);
  await page.fill('#task-create-form textarea[name="description"]', 'Замени текст в блоке .note на короткое описание тестового проекта. Не меняй структуру, шапку, цвета, шрифты и адаптивность. Это отдельная проверка AI Agent Control.');
  await page.screenshot({ path: path.join(OUT, 'agent-01-tasks-before.png') });
  await page.click('#task-create-form button[type="submit"]');
  await page.waitForFunction((wanted) => document.body.innerText.includes(wanted), title, { timeout: 30000 });
  const taskId = await page.locator(`[data-task-ai]`).first().getAttribute('data-task-ai');
  assert.ok(taskId, 'task id');
  await page.screenshot({ path: path.join(OUT, 'agent-02-task-created.png') });

  await page.goto(`${STUDIO}/#/p/${PROJECT}/ai?task=${encodeURIComponent(taskId)}`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForSelector('#agent-plan-btn', { timeout: 30000 });
  assert.ok(await page.locator('#agent-model-select option').count() >= 2, 'real models are shown');
  assert.ok(await page.locator('#agent-effort-select option').count() >= 3, 'real efforts are shown');
  await page.screenshot({ path: path.join(OUT, 'agent-03-runner-model-effort.png') });

  await page.click('#agent-plan-btn');
  await page.waitForSelector('#agent-approve', { timeout: 300000 });
  await page.screenshot({ path: path.join(OUT, 'agent-04-plan-approval.png') });

  await page.click('#agent-approve');
  await page.waitForSelector('#agent-execute', { timeout: 30000 });
  await page.screenshot({ path: path.join(OUT, 'agent-05-plan-approved.png') });

  await page.click('#agent-execute');
  await page.waitForSelector('#agent-accept', { timeout: 300000 });
  await page.screenshot({ path: path.join(OUT, 'agent-06-execution-review.png') });

  await page.click('#agent-preview');
  await page.waitForSelector('#agent-preview-open', { timeout: 120000 });
  await page.screenshot({ path: path.join(OUT, 'agent-06b-preview.png') });
  const previewUrl = await page.locator('#agent-preview-open').getAttribute('href');
  const previewPage = await context.newPage();
  await previewPage.goto(previewUrl, { waitUntil: 'networkidle', timeout: 30000 });
  assert.match(await previewPage.locator('body').innerText(), /Тестовый проект SAPUN Site Studio/);
  await previewPage.screenshot({ path: path.join(OUT, 'agent-06c-preview-site.png') });
  await previewPage.close();

  await page.click('#agent-accept');
  await page.waitForTimeout(2500);
  await page.screenshot({ path: path.join(OUT, 'agent-07-completed.png') });

  await page.goto(`${STUDIO}/#/p/${PROJECT}/memory`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForSelector('#memory-content .memory-file', { timeout: 30000 });
  await page.evaluate(() => document.querySelectorAll('#memory-content details').forEach((d) => { d.open = true; }));
  const memoryText = await page.locator('#memory-content').innerText();
  assert.match(memoryText, new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(memoryText, /CURRENT_STATE\.md/);
  await page.screenshot({ path: path.join(OUT, 'agent-08-memory-after-restart.png') });

  const reload = await page.goto(`${STUDIO}/#/p/${PROJECT}/ai`, { waitUntil: 'networkidle', timeout: 60000 });
  assert.equal(reload?.status(), 200);
  await page.waitForSelector('#agent-run .badge, .agent-run', { timeout: 30000 });
  assert.match(await page.locator('main').innerText(), new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  await page.screenshot({ path: path.join(OUT, 'agent-09-after-reload.png') });

  assert.equal(errors.length, 0, errors.join(' | '));
  console.log(`PASS: UI task → plan → owner approval → Hermes execution → review → accept → Git memory → reload. Task ${taskId}; ${title}`);
} finally {
  await browser.close();
}
