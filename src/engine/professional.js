// Professional composition gallery.
// Sources: Bootstrap 5.3.3 examples and docs (MIT). Each variant keeps the
// source's markup and grid; only the content and the brand palette change.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PRO = path.join(ROOT, 'library', 'professional');
const MEDIA = process.env.STUDIO_DATA_DIR
  ? path.join(process.env.STUDIO_DATA_DIR, 'media', 'professional')
  : path.join(ROOT, 'data', 'media', 'professional');

const ORDER = ['heroes', 'headings', 'texts', 'media-text', 'cards', 'pricing', 'steps', 'faq', 'cta', 'nav-footer'];

const BRAND_CSS = `
:root{
  --bs-body-font-family:"Avenir Next","Helvetica Neue",Helvetica,Arial,sans-serif;
  --bs-body-color:#14140f;
  --bs-body-bg:#ffffff;
  --bs-secondary-color:#6b6a63;
  --bs-border-color:#e3e0d8;
  --bs-body-tertiary-bg:#f6f5f1;
  --bs-link-color:#14140f;
  --bs-link-hover-color:#000;
  --bs-dark-rgb:20,20,15;
  --bs-accordion-active-bg:#f3f1ec;
  --bs-accordion-active-color:#14140f;
  --bs-accordion-btn-color:#14140f;
  --bs-accordion-btn-focus-box-shadow:none;
  --bs-accordion-border-color:#e3e0d8;
}
body{-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
.accordion{--bs-accordion-active-bg:#f3f1ec;--bs-accordion-active-color:#14140f;--bs-accordion-btn-active-color:#14140f}
h1,h2,h3,h4,.display-1,.display-2,.display-3,.display-4,.display-5,.display-6{letter-spacing:-.015em;text-wrap:balance}
p,li{text-wrap:pretty}
.lead{font-weight:400}
.container{max-width:1140px}
`;

function collections() {
  return readJson(path.join(PRO, 'collections.json'), { collections: [], styles: [] });
}

function collectionOf(variant) {
  const all = collections().collections;
  return all.find((c) => c.id === (variant.source?.collection || 'bootstrap')) || all[0] || null;
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

export function listProfessional() {
  const approvals = readJson(path.join(PRO, 'approvals.json'), {});
  const sources = readJson(path.join(PRO, 'sources.json'), []);
  const meta = collections();
  const categories = [];
  for (const name of ORDER) {
    const file = path.join(PRO, `${name}.json`);
    if (!fs.existsSync(file)) continue;
    const data = readJson(file, null);
    if (!data) continue;
    categories.push({
      category: name,
      title: data.title,
      variants: data.variants.map((v) => ({
        id: v.id,
        title: v.title,
        notes: v.notes,
        source: v.source,
        collection: collectionOf(v)?.id || 'bootstrap',
        collectionName: collectionOf(v)?.name || '',
        style: v.style || collectionOf(v)?.style || 'minimal',
        decision: approvals[v.id]?.decision || 'pending',
        decidedAt: approvals[v.id]?.at || null,
        shotDesktop: hasShot(v.id, 1440) ? `/media/professional/${v.id}-1440.png` : null,
        shotMobile: hasShot(v.id, 390) ? `/media/professional/${v.id}-390.png` : null,
      })),
    });
  }
  return { categories, sources, order: ORDER, collections: meta.collections, styles: meta.styles };
}

function hasShot(id, width) {
  return fs.existsSync(path.join(MEDIA, `${id}-${width}.png`));
}

function findVariant(id) {
  for (const name of ORDER) {
    const file = path.join(PRO, `${name}.json`);
    if (!fs.existsSync(file)) continue;
    const data = readJson(file, null);
    const hit = data?.variants?.find((v) => v.id === id);
    if (hit) return { ...hit, category: name, categoryTitle: data.title };
  }
  return null;
}

export function renderProfessionalView(id, { embed = false, html: htmlOverride = null } = {}) {
  const variant = findVariant(id);
  if (!variant) return null;
  const col = collectionOf(variant);
  const styles = (col?.css || ['assets/bootstrap.min.css'])
    .map((rel) => fs.existsSync(path.join(PRO, rel)) ? `<style>${fs.readFileSync(path.join(PRO, rel), 'utf8')}</style>` : '')
    .join('\n');
  const fonts = (col?.fonts || []).map((href) => `<link rel="stylesheet" href="${escapeHtml(href)}">`).join('');
  const brand = col?.id === 'bootstrap' || col?.id === 'startbootstrap-modern-business' ? `<style>${BRAND_CSS}</style>` : '';
  const raw = htmlOverride ?? variant.html;
  const html = col?.wrapper === 'html5up'
    ? `<div id="wrapper"><div id="main"><div class="inner">${raw}</div></div></div>`
    : raw;
  return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(variant.title)} — ${escapeHtml(variant.categoryTitle)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
${fonts}
${styles}${brand}
</head><body class="${escapeHtml(col?.bodyClass || '')}">
${html}
</body></html>`;
}

export function renderCompare(a, b) {
  const va = findVariant(a);
  const vb = findVariant(b);
  if (!va || !vb) return null;
  const frame = (v, side) => `
  <figure class="cmp-figure">
    <figcaption><b>${side}</b> · ${escapeHtml(v.title)}<br><span>${escapeHtml(v.source.label)} · ${escapeHtml(v.source.license)}</span></figcaption>
    <div class="cmp-frame"><iframe src="/api/engine/professional/${encodeURIComponent(v.id)}/view" loading="lazy"></iframe></div>
  </figure>`;
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Сравнение композиций</title>
<style>
:root{--ink:#14140f;--muted:#6b6a63;--line:#e3e0d8;--bg:#faf9f6}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 "Avenir Next","Helvetica Neue",Arial,sans-serif}
header{position:sticky;top:0;z-index:5;display:flex;gap:12px;align-items:center;padding:10px 16px;background:#fff;border-bottom:1px solid var(--line)}
h1{font-size:15px;margin:0 12px 0 0;font-weight:600}
button{font:inherit;padding:6px 12px;border:1px solid var(--line);background:#fff;border-radius:999px;cursor:pointer}
button[aria-pressed="true"]{background:var(--ink);color:#fff;border-color:var(--ink)}
main{display:grid;grid-template-columns:1fr 1fr;gap:16px;padding:16px}
.cmp-figure{margin:0}
figcaption{font-size:13px;margin-bottom:8px;color:var(--ink)}
figcaption span{color:var(--muted)}
.cmp-frame{background:#fff;border:1px solid var(--line);border-radius:10px;overflow:hidden;height:calc(100vh - 120px)}
.cmp-frame iframe{width:100%;height:100%;border:0;background:#fff}
body[data-width="390"] main{grid-template-columns:1fr 1fr}
body[data-width="390"] .cmp-frame{height:calc(100vh - 120px)}
body[data-width="390"] .cmp-frame iframe{width:390px;margin:0 auto;display:block}
</style></head><body data-width="1440">
<header><h1>Было / варианты</h1>
<button id="w1440" aria-pressed="true">Desktop 1440</button>
<button id="w390" aria-pressed="false">Mobile 390</button>
<a href="#" onclick="window.close();return false" style="margin-left:auto;color:var(--muted)">Закрыть</a></header>
<main>${frame(va, 'Вариант A')}${frame(vb, 'Вариант B')}</main>
<script>
const setW = (w) => { document.body.dataset.width = w; document.querySelector('#w1440').setAttribute('aria-pressed', String(w === '1440')); document.querySelector('#w390').setAttribute('aria-pressed', String(w === '390')); };
document.querySelector('#w1440').onclick = () => setW('1440');
document.querySelector('#w390').onclick = () => setW('390');
</script></body></html>`;
}

export function decideProfessional(id, { decision, by = 'owner' }) {
  const variant = findVariant(id);
  if (!variant) throw new Error('Вариант не найден');
  if (!['approved', 'rejected', 'pending'].includes(decision)) throw new Error('Недопустимое решение');
  const file = path.join(PRO, 'approvals.json');
  const approvals = readJson(file, {});
  if (decision === 'pending') delete approvals[id];
  else approvals[id] = { decision, by, at: new Date().toISOString() };
  writeJson(file, approvals);
  return approvals[id] || { decision: 'pending' };
}

export function addProfessionalSource({ url, label, license, category, note }) {
  const clean = String(url || '').trim();
  let parsed;
  try { parsed = new URL(clean); } catch { throw new Error('Укажите корректный адрес источника'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Только http(s)');
  if (!String(label || '').trim()) throw new Error('Укажите название');
  const file = path.join(PRO, 'sources.json');
  const sources = readJson(file, []);
  sources.push({
    url: clean,
    label: String(label).trim(),
    license: String(license || '').trim() || 'уточнить',
    category: String(category || '').trim() || null,
    note: String(note || '').trim() || null,
    addedAt: new Date().toISOString(),
  });
  writeJson(file, sources);
  return sources[sources.length - 1];
}

export function professionalAsset(rel) {
  const safe = path.normalize(rel).replace(/^(\.\.(\/|\\|$))+/, '');
  const file = path.join(PRO, 'assets', safe);
  if (!file.startsWith(path.join(PRO, 'assets'))) return null;
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return null;
  return file;
}

export function professionalIds() {
  return ORDER.flatMap((name) => {
    const data = readJson(path.join(PRO, `${name}.json`), null);
    return (data?.variants || []).map((v) => v.id);
  });
}

export function professionalMediaDir() {
  fs.mkdirSync(MEDIA, { recursive: true });
  return MEDIA;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
