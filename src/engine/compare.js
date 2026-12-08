import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { MEDIA_DIR, ensureDir, nowIso } from '../util.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const WIDTHS = [1440, 390];

/**
 * Side-by-side comparison of two real pages (production vs a worktree build).
 * Both are captured in the same browser, viewport and locale; nothing is mocked.
 */
export async function comparePages({ projectId, beforeUrl, afterUrl, locale = 'ru', widths = WIDTHS, labelBefore = 'Исходная страница', labelAfter = 'Исправленная страница', route = '/' }) {
  if (!beforeUrl || !afterUrl) throw new Error('Нужны оба адреса: исходный и исправленный');
  const id = `cmp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const dir = ensureDir(path.join(MEDIA_DIR, 'compare', id));
  const shots = {};
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: locale === 'ru' ? 'ru-RU' : 'en-GB', reducedMotion: 'reduce' });
    const page = await context.newPage();
    for (const width of widths) {
      await page.setViewportSize({ width, height: width <= 500 ? 844 : 1000 });
      for (const [key, url] of [['before', beforeUrl], ['after', afterUrl]]) {
        try {
          await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
          await page.waitForSelector('main section', { timeout: 30000 }).catch(() => {});
          await dismissConsent(page);
          await settle(page);
          const file = path.join(dir, `${key}-${width}.png`);
          await page.screenshot({ path: file, fullPage: true, timeout: 45000, animations: 'disabled', caret: 'hide' });
          shots[`${key}-${width}`] = file;
        } catch (err) {
          errors.push(`${key} ${width}: ${err.message.split('\n')[0]}`);
        }
      }
    }
    await context.close();
  } finally {
    await browser.close().catch(() => {});
  }
  if (!shots['before-1440'] || !shots['after-1440']) throw new Error(`Не удалось снять сравнение: ${errors.join('; ')}`);

  const html = comparisonHtml({ id, beforeUrl, afterUrl, shots, widths, labelBefore, labelAfter, locale, route, errors });
  fs.writeFileSync(path.join(dir, 'compare.html'), html);
  return {
    id, dir, shots, errors,
    compareUrl: `/media/compare/${id}/compare.html`,
    beforeUrl, afterUrl, route, locale, createdAt: nowIso(),
  };
}

/** Cookie banners differ by environment; dismiss them so the page layout is compared. */
async function dismissConsent(page) {
  const labels = /^(Отклонить|Принять|Разрешить|Reject|Decline|Deny|Accept all|Accept)$/i;
  try {
    const buttons = page.locator('button, [role="button"]');
    const count = Math.min(await buttons.count(), 40);
    for (let i = 0; i < count; i++) {
      const text = (await buttons.nth(i).innerText().catch(() => '')).trim();
      if (labels.test(text)) { await buttons.nth(i).click({ timeout: 2000 }).catch(() => {}); break; }
    }
    await page.waitForTimeout(300);
  } catch { /* no banner */ }
}

async function settle(page) {
  try { await page.evaluate(() => document.fonts?.ready); } catch { /* ignore */ }
  try {
    await page.evaluate(async () => {
      const step = 700;
      const max = Math.min(document.documentElement.scrollHeight, 12000);
      for (let y = 0; y < max; y += step) {
        window.scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 30));
      }
      window.scrollTo(0, 0);
    });
  } catch { /* page may navigate */ }
  await page.waitForTimeout(400);
}

function comparisonHtml({ id, beforeUrl, afterUrl, shots, widths, labelBefore, labelAfter, locale, route, errors }) {
  const tabs = widths.map((w, i) => `<button data-pane="w${w}" aria-pressed="${i === 0}">${w === 390 ? 'Mobile · 390' : `Desktop · ${w}`}</button>`).join('');
  const panes = widths.map((w, i) => `<section class="pane${i === 0 ? ' on' : ''}" id="pane-w${w}">
    <div class="cols">
      <div class="col"><h2>${esc(labelBefore)}</h2><div class="scroll" data-side="before"><img src="${esc(path.basename(shots[`before-${w}`] || ''))}" alt="${esc(labelBefore)}"></div></div>
      <div class="col"><h2>${esc(labelAfter)}</h2><div class="scroll" data-side="after"><img src="${esc(path.basename(shots[`after-${w}`] || ''))}" alt="${esc(labelAfter)}"></div></div>
    </div>
  </section>`).join('');

  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Сравнение страницы · ${esc(route)}</title>
<style>
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif;background:#f1ece2;color:#1a1814}
header{padding:16px 22px;border-bottom:1px solid #d9d0bf;background:#fffdf7}
h1{margin:0 0 4px;font-size:17px}
.meta{color:#736c5f;font-size:12px;line-height:1.5}
.meta code{font-family:ui-monospace,Menlo,monospace}
nav{padding:10px 22px;background:#fffdf7;border-bottom:1px solid #d9d0bf;display:flex;gap:8px}
button{border:1px solid #d9d0bf;background:#fff;padding:6px 12px;border-radius:8px;cursor:pointer;font-size:13px}
button[aria-pressed="true"]{background:#1a1814;color:#fff;border-color:#1a1814}
.pane{display:none;padding:14px 18px}.pane.on{display:block}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:12px;align-items:start}
.col{background:#fffdf7;border:1px solid #d9d0bf;border-radius:10px;overflow:hidden;min-width:0}
.col h2{font-size:11px;text-transform:uppercase;letter-spacing:.08em;margin:0;padding:9px 12px;border-bottom:1px solid #d9d0bf;color:#736c5f;font-weight:700}
.scroll{height:calc(100vh - 190px);overflow:auto}
.scroll img{display:block;width:100%}
.warn{margin:10px 22px;padding:9px 12px;border:1px solid #e7c98f;background:#fffaf0;border-radius:8px;font-size:12px;color:#6d4c11}
</style></head><body>
<header>
  <h1>${esc(route)} — исходная и исправленная страница</h1>
  <div class="meta">Слева: <code>${esc(beforeUrl)}</code><br>Справа: <code>${esc(afterUrl)}</code><br>
  ${esc(locale.toUpperCase())} · Chrome · ${esc(new Date().toISOString().slice(0, 10))} · план ${esc(id)} · прокрутка синхронизирована</div>
</header>
<nav>${tabs}</nav>
${errors.length ? `<div class="warn">Не снято: ${esc(errors.join('; '))}</div>` : ''}
${panes}
<script>
const panes=[...document.querySelectorAll('.pane')];const btns=[...document.querySelectorAll('nav button')];
btns.forEach(b=>b.onclick=()=>{btns.forEach(x=>x.setAttribute('aria-pressed',String(x===b)));panes.forEach(p=>p.classList.toggle('on',p.id==='pane-'+b.dataset.pane));sync();});
function sync(){
  document.querySelectorAll('.cols').forEach(cols=>{
    const l=cols.querySelector('[data-side="before"]');const r=cols.querySelector('[data-side="after"]');
    if(!l||!r||l.dataset.bound) return; l.dataset.bound='1'; r.dataset.bound='1'; let lock=false;
    const set=(src,dst)=>{if(lock)return;lock=true;const p=src.scrollTop/Math.max(1,src.scrollHeight-src.clientHeight);dst.scrollTop=p*(dst.scrollHeight-dst.clientHeight);lock=false;};
    l.addEventListener('scroll',()=>set(l,r));r.addEventListener('scroll',()=>set(r,l));
  });
}
sync();
</script></body></html>`;
}
