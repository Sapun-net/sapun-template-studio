import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../../util.js';

const LIBRARY_DIR = path.join(ROOT, 'library');

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function brandDir(slug) {
  const dir = path.join(LIBRARY_DIR, String(slug || '').replace(/[^a-z0-9-]/gi, ''));
  if (!dir.startsWith(LIBRARY_DIR)) throw new Error('Некорректный бренд');
  return dir;
}

export function loadBrand(slug) {
  const dir = brandDir(slug);
  const file = path.join(dir, 'brand.json');
  if (!fs.existsSync(file)) throw new Error(`Бренд ${slug} не найден`);
  return { dir, brand: JSON.parse(fs.readFileSync(file, 'utf8')), baseCss: fs.readFileSync(path.join(dir, 'base.css'), 'utf8') };
}

export function listPatterns(slug) {
  const dir = path.join(brandDir(slug), 'sections');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => fs.existsSync(path.join(dir, name, 'section.json'))).map((name) => loadPattern(slug, name));
}

export function loadPattern(slug, name) {
  const safe = String(name || '').replace(/[^a-z0-9-]/gi, '');
  const dir = path.join(brandDir(slug), 'sections', safe);
  if (!dir.startsWith(LIBRARY_DIR) || !fs.existsSync(path.join(dir, 'section.json'))) throw new Error(`Паттерн ${name} не найден`);
  const variantsDir = path.join(dir, 'variants');
  const variants = {};
  if (fs.existsSync(variantsDir)) {
    for (const file of fs.readdirSync(variantsDir).filter((f) => f.endsWith('.html'))) {
      variants[file.replace(/\.html$/, '')] = fs.readFileSync(path.join(variantsDir, file), 'utf8');
    }
  }
  const defaultHtml = fs.existsSync(path.join(dir, 'section.html'))
    ? fs.readFileSync(path.join(dir, 'section.html'), 'utf8')
    : Object.values(variants)[0] || '';
  return {
    slug: safe,
    dir,
    manifest: JSON.parse(fs.readFileSync(path.join(dir, 'section.json'), 'utf8')),
    html: defaultHtml,
    variants,
    css: fs.readFileSync(path.join(dir, 'section.css'), 'utf8'),
  };
}

export function loadContent(slug, contentId) {
  const safe = String(contentId || '').replace(/[^a-z0-9-]/gi, '');
  const file = path.join(brandDir(slug), 'content', `${safe}.json`);
  if (!file.startsWith(LIBRARY_DIR) || !fs.existsSync(file)) throw new Error(`Содержание ${contentId} не найдено`);
  return { ...JSON.parse(fs.readFileSync(file, 'utf8')), path: file };
}

export function listContent(slug) {
  const dir = path.join(brandDir(slug), 'content');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => {
    const data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    return { id: data.id || f.replace(/\.json$/, ''), title: data.title || f, route: data.route || '', locale: data.locale || '', sections: (data.sections || []).length };
  });
}

/* ---------------- slot rendering ---------------- */

function mediaPlaceholder() {
  return `<svg viewBox="0 0 1200 800" role="img" aria-label="Медиа 3:2 — место для реального изображения" style="width:100%;height:auto;display:block;border-radius:14px">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#f4f3ef"/><stop offset="1" stop-color="#e5e2da"/>
  </linearGradient></defs>
  <rect width="1200" height="800" fill="url(#g)"/>
  <g fill="none" stroke="#c7c1b6" stroke-width="3">
    <rect x="60" y="60" width="1080" height="680" rx="18"/>
    <path d="M60 600 L360 380 L620 600 L860 420 L1140 600"/>
    <circle cx="880" cy="220" r="56"/>
  </g>
  <text x="60" y="760" font-family="Arial" font-size="26" fill="#6b6b63">media 3:2 · placeholder</text>
</svg>`;
}

function renderSlot(name, value) {
  if (value === undefined || value === null) return '';
  if (name === 'body') {
    const arr = Array.isArray(value) ? value : [value];
    return arr.map((p) => `<p>${esc(p)}</p>`).join('');
  }
  if (name === 'bullets') {
    const arr = Array.isArray(value) ? value : [value];
    return `<ul>${arr.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>`;
  }
  if (name === 'actions') {
    const arr = Array.isArray(value) ? value : [value];
    return arr.map((a) => {
      const label = typeof a === 'string' ? a : a.label;
      const style = typeof a === 'object' && a.style === 'primary' ? ' de-btn--primary' : '';
      return `<a class="de-btn${style}" href="#" aria-disabled="true">${esc(label)}</a>`;
    }).join('');
  }
  if (name === 'items') {
    const arr = Array.isArray(value) ? value : [];
    return arr.map((it) => `<article class="de-card">
      ${it.label ? `<p class="de-card__label">${esc(it.label)}</p>` : ''}
      <h3 class="de-h3">${esc(it.title)}</h3>
      <p>${esc(it.body || '')}</p>
      ${it.meta ? `<p class="de-card__meta">${esc(it.meta)}</p>` : ''}
    </article>`).join('');
  }
  if (name === 'stats') {
    const arr = Array.isArray(value) ? value : [];
    return arr.map((it) => `<div class="de-stat">
      <div class="de-stat__value">${esc(it.value)}</div>
      <div class="de-stat__label">${esc(it.label || '')}</div>
    </div>`).join('');
  }
  if (name === 'steps') {
    const arr = Array.isArray(value) ? value : [];
    return arr.map((step, i) => `<li class="de-step">
      <span class="de-step__n">${String(i + 1).padStart(2, '0')}</span>
      <span class="de-step__text">${esc(typeof step === 'string' ? step : step.title)}</span>
    </li>`).join('');
  }
  if (name === 'media') {
    return value === 'placeholder' ? mediaPlaceholder() : `<img src="${esc(value)}" alt="">`;
  }
  return esc(value);
}

export function renderSection(pattern, content, variant) {
  let html = pattern.variants?.[variant] || pattern.html;
  const values = { ...content, variant };
  html = html.replace(/\{\{#(\w+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_, key, body) => {
    const v = values[key];
    const has = Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null && String(v).trim() !== '';
    return has ? body : '';
  });
  html = html.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    if (key === 'variant') return esc(variant);
    return renderSlot(key, values[key]);
  });
  return html;
}

export function buildDocument({ brand, baseCss, usedPatterns, sectionsHtml, title }) {
  const css = [baseCss, ...usedPatterns.map((p) => p.css)].join('\n');
  return `<!doctype html>
<html lang="${esc(brand.locale || 'ru')}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title || 'SAPUN Design Engine — композиция')}</title>
<style>${css}</style>
</head>
<body>
${sectionsHtml}
</body>
</html>`;
}
