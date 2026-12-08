// Design discovery, freezing and deterministic reuse.
//
// The engine never invents a layout: discovery only proposes sources and
// variants that already have code and a licence; freezing records an approved
// variant with hashes and reference shots; compose rebuilds the approved markup
// with new text without touching layout, typography or spacing.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cheerio from 'cheerio';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PRO = path.join(ROOT, 'library', 'professional');
const REGISTRY = path.join(ROOT, 'library', 'registry', 'sources.json');
const APPROVED = path.join(ROOT, 'library', 'approved');
const DATA = process.env.STUDIO_DATA_DIR ? path.join(process.env.STUDIO_DATA_DIR, 'media') : path.join(ROOT, 'data', 'media');

const KEYWORDS = {
  heroes: ['первый экран', 'герой', 'hero', 'заголовок сайта', 'главный экран', 'шапка сайта'],
  headings: ['заголовок', 'заголовки', 'подзаголовок', 'eyebrow', 'шапка раздела', 'пояснение'],
  texts: ['текст', 'текстов', 'абзац', 'описание', 'статья', 'контент'],
  'media-text': ['изображени', 'фото', 'картинк', 'медиа'],
  cards: ['карточк', 'услуг', 'товар', 'каталог', 'плитк'],
  pricing: ['тариф', 'цена', 'стоимост', 'план', 'подписк', 'прайс'],
  steps: ['этап', 'шаг', 'процесс', 'как работает', 'сценари'],
  faq: ['faq', 'вопрос', 'ответ', 'частые'],
  cta: ['cta', 'призыв', 'форма', 'заявк', 'кнопк', 'контакт'],
  'nav-footer': ['навигац', 'меню', 'футер', 'подвал', 'шапк'],
};

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

export function categoriesFromBrief(brief) {
  const text = String(brief || '').toLowerCase();
  const found = [];
  for (const [cat, words] of Object.entries(KEYWORDS)) {
    if (words.some((w) => text.includes(w))) found.push(cat);
  }
  return found;
}

export function discover({ brief, categories } = {}) {
  const wanted = (categories?.length ? categories : categoriesFromBrief(brief));
  const registry = readJson(REGISTRY, { sources: [] }).sources;
  const approvals = readJson(path.join(PRO, 'approvals.json'), {});
  const local = [];
  for (const file of fs.readdirSync(PRO).filter((f) => f.endsWith('.json') && !['collections', 'approvals', 'sources'].includes(f.replace('.json', '')))) {
    const data = readJson(path.join(PRO, file), null);
    if (!data?.variants) continue;
    for (const v of data.variants) {
      if (!wanted.length || wanted.includes(data.category)) {
        local.push({ ...v, category: data.category, categoryTitle: data.title, decision: approvals[v.id]?.decision || 'pending' });
      }
    }
  }

  const sources = registry
    .map((s) => {
      const matched = s.provides.filter((c) => !wanted.length || wanted.includes(c));
      return { ...s, matched, score: matched.length * (s.code ? 2 : 1) };
    })
    .filter((s) => s.matched.length && s.code)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

  const references = registry
    .filter((s) => !s.code && s.provides.some((c) => !wanted.length || wanted.includes(c)))
    .map((s) => ({ id: s.id, name: s.name, url: s.url, note: s.note }));

  const gaps = (wanted.length ? wanted : Object.keys(KEYWORDS)).filter((cat) => !local.some((v) => v.category === cat && v.decision === 'approved'));

  return {
    brief: String(brief || ''),
    categories: wanted,
    sources: sources.slice(0, 6),
    references: references.slice(0, 4),
    variants: local
      .map((v) => ({ ...v, fit: wanted.includes(v.category) ? 2 : 1, approved: v.decision === 'approved' }))
      .sort((a, b) => Number(b.approved) - Number(a.approved) || b.fit - a.fit),
    gaps,
    note: sources.length
      ? 'Показаны источники с доступным кодом и явной лицензией. Визуальные референсы вдохновляют, но их код не переносится.'
      : 'Для этих категорий в реестре нет источника с кодом — нужен новый источник, а не импровизация.',
  };
}

/* ---------------- freezing an approved composition ---------------- */

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function findVariantRaw(id) {
  for (const file of fs.readdirSync(PRO).filter((f) => f.endsWith('.json'))) {
    const data = readJson(path.join(PRO, file), null);
    const hit = data?.variants?.find((v) => v.id === id);
    if (hit) return { variant: hit, category: data.category, categoryTitle: data.title, file };
  }
  return null;
}

const SLOT_SELECTOR = 'h1, h2, h3, h4, p, li, a, span, button, small, strong, div';

function ownText($, el) {
  const $el = $(el);
  if ($el.children().length) {
    // Берём только прямые текстовые узлы: так иконка внутри li не мешает тексту.
    return $el.contents().filter((_, n) => n.type === 'text').text().trim();
  }
  return $el.text().trim();
}

function extractSlots(html) {
  const $ = cheerio.load(html, null, false);
  const slots = [];
  $(SLOT_SELECTOR).each((i, el) => {
    const text = ownText($, el);
    if (!text) return;
    slots.push({ i: slots.length, tag: el.tagName, text });
  });
  return slots;
}

function recordPath(id) {
  return path.join(APPROVED, `${id}.json`);
}

function baseId(id) {
  return String(id).startsWith('test-') ? String(id).slice(5) : String(id);
}

export function freezeApproved(id, { by = 'owner' } = {}) {
  const found = findVariantRaw(baseId(id));
  if (!found) throw new Error('Вариант не найден');
  const { variant, category, categoryTitle } = found;
  const slots = extractSlots(variant.html);
  const record = {
    id: variant.id,
    title: variant.title,
    category,
    categoryTitle,
    style: variant.style || null,
    source: variant.source,
    notes: variant.notes,
    approvedBy: by,
    approvedAt: new Date().toISOString(),
    htmlHash: sha256(variant.html),
    slots,
    shots: {
      desktop: fs.existsSync(path.join(PRO, '..', '..', 'data', 'media', 'professional', `${id}-1440.png`)) ? `/media/professional/${id}-1440.png` : null,
      mobile: fs.existsSync(path.join(PRO, '..', '..', 'data', 'media', 'professional', `${id}-390.png`)) ? `/media/professional/${id}-390.png` : null,
    },
    rules: {
      layout: 'Композиция фиксирована: сетка, пропорции, отступы и типографика источника.',
      content: 'Меняется только текст и допустимые изображения; переносы строк — по смыслу.',
      adaptation: 'Длинный текст переносится внутри своего блока, без изменения соседних колонок.',
    },
  };
  record.id = String(id);
  record.test = by === 'test';
  writeJson(recordPath(id), record);
  if (by !== 'test') {
    const index = readJson(path.join(APPROVED, 'index.json'), { items: [] });
    const items = index.items.filter((x) => x.id !== id);
    items.push({ id, title: record.title, category, source: record.source?.label, license: record.source?.license, approvedAt: record.approvedAt, htmlHash: record.htmlHash });
    writeJson(path.join(APPROVED, 'index.json'), { items });
  }
  return record;
}

export function unfreezeApproved(id) {
  const file = recordPath(id);
  if (fs.existsSync(file)) fs.unlinkSync(file);
  const index = readJson(path.join(APPROVED, 'index.json'), { items: [] });
  writeJson(path.join(APPROVED, 'index.json'), { items: index.items.filter((x) => x.id !== id) });
  return { ok: true };
}

export function listApproved() {
  return readJson(path.join(APPROVED, 'index.json'), { items: [] }).items
    .map((item) => ({ ...item, record: readJson(recordPath(item.id), null) }))
    .filter((x) => x.record);
}

export function approvedSlots(id) {
  const record = readJson(recordPath(id), null);
  if (!record) throw new Error('Композиция не утверждена');
  return record.slots;
}

/* ---------------- deterministic compose ---------------- */

export function composeApproved(id, content = {}) {
  const record = readJson(recordPath(id), null);
  if (!record) throw new Error('Композиция не утверждена — собрать можно только утверждённую');
  const found = findVariantRaw(baseId(id));
  if (!found) throw new Error('Исходный вариант не найден');
  if (sha256(found.variant.html) !== record.htmlHash) {
    throw new Error('Код утверждённой композиции изменился — утверждение аннулировано, нужна новая приёмка');
  }

  const $ = cheerio.load(found.variant.html, null, false);
  let applied = 0;
  let index = 0;
  $(SLOT_SELECTOR).each((i, el) => {
    const $el = $(el);
    const text = ownText($, el);
    if (!text) return;
    const slot = record.slots[index];
    index += 1;
    const replacement = slot ? content[String(slot.i)] ?? content[slot.text] : undefined;
    if (typeof replacement !== 'string' || !replacement.length) return;
    if ($el.children().length) {
      $el.contents().filter((_, n) => n.type === 'text').first().replaceWith(replacement);
    } else {
      $el.text(replacement);
    }
    applied += 1;
  });
  if (applied === 0) throw new Error('Ни одна замена не применена — текст не совпал ни с одним слотом');

  const html = $.html();
  const dir = path.join(DATA, 'composed', id);
  fs.mkdirSync(dir, { recursive: true });
  const key = sha256(html).slice(0, 12);
  fs.writeFileSync(path.join(dir, `${key}.json`), JSON.stringify({ id, html, content, at: new Date().toISOString() }, null, 2));
  return { id, key, url: `/api/engine/approved/${id}/composed/${key}`, applied, slots: record.slots.length };
}

export function composedView(id, key) {
  const file = path.join(DATA, 'composed', id, `${key}.json`);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
