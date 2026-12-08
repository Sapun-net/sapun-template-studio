import fs from 'node:fs';
import path from 'node:path';
import { MEDIA_DIR, ensureDir } from '../util.js';
import { loadBrand, listPatterns, renderSection, buildDocument } from './layout/render.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * Visual catalogue of every composition and variant with its example content.
 * One page, so the owner can compare variants of the same block side by side.
 */
export function buildGallery(slug) {
  const { brand, baseCss } = loadBrand(slug);
  const patterns = listPatterns(slug);
  const dir = ensureDir(path.join(MEDIA_DIR, 'library'));
  const parts = [];
  const nav = [];

  for (const pattern of patterns) {
    const variants = pattern.manifest.variants?.length
      ? pattern.manifest.variants
      : [{ id: 'default', title: 'Единственный вариант' }];
    nav.push(`<a href="#${esc(pattern.slug)}">${esc(pattern.manifest.title || pattern.slug)}</a>`);
    for (const variant of variants) {
      const content = pattern.manifest.example || {};
      const anchor = `${pattern.slug}-${variant.id}`;
      parts.push(`<div class="gal-block" id="${esc(anchor)}">
  <div class="gal-label"><span class="gal-num">${esc(pattern.slug)} / ${esc(variant.id)}</span>
    <span class="gal-title">${esc(variant.title || '')}</span>
    <span class="gal-why">${esc(variant.use_when || '')}</span>
    <span class="gal-measure">${variant.measure?.body ? `мера ${esc(variant.measure.body)}` : ''}</span>
  </div>
  ${renderSection(pattern, content, variant.id)}
</div>`);
    }
  }

  const title = `Библиотека композиций · ${brand.name || slug}`;
  const body = `<nav class="gal-nav">${nav.join('')}</nav>${parts.join('\n')}`;
  const html = buildDocument({ brand: { ...brand, locale: 'ru' }, baseCss, usedPatterns: patterns, sectionsHtml: body, title })
    .replace('</head>', `<style>
    .gal-nav{position:sticky;top:0;z-index:9;display:flex;gap:18px;flex-wrap:wrap;padding:14px 24px;background:#fffdf7;border-bottom:1px solid var(--de-line);font:600 13px/1 var(--de-font)}
    .gal-nav a{color:var(--de-muted-fg);text-decoration:none}
    .gal-nav a:hover{color:var(--de-fg)}
    .gal-block{border-bottom:1px solid var(--de-line)}
    .gal-label{display:flex;gap:12px;align-items:baseline;flex-wrap:wrap;padding:10px 24px;background:#f4f3ef;border-bottom:1px solid var(--de-line);font:400 12.5px/1.4 var(--de-font);color:#6b6b63}
    .gal-num{font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:#9c651a}
    .gal-title{font-weight:600;color:#111}
    .gal-why{max-width:640px}
    .gal-measure{margin-left:auto;font-variant-numeric:tabular-nums}
  </style></head>`);
  const file = path.join(dir, `gallery-${slug}.html`);
  fs.writeFileSync(file, html);
  return { file, url: `/media/library/gallery-${slug}.html`, sections: patterns.length, variants: parts.length };
}
