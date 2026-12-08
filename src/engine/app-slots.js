// Explicit text slots for React / Next / Vue / Svelte templates.
//
// A slot is a concrete place in the template source: a JSX text node, a known
// attribute, or a string assigned to a label-like key. Approval freezes the
// slot table; composition rewrites only those offsets, so the approved
// composition (layout, classes, components) is never touched.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SOURCE_EXT = /\.(tsx|jsx|ts|js|vue|svelte|html)$/i;
const SKIP_DIRS = new Set(['node_modules', '.next', 'dist', 'build', '.git', 'out', 'public', 'assets']);

function walk(dir, prefix = '', out = []) {
  for (const it of fs.readdirSync(dir, { withFileTypes: true })) {
    if (it.name.startsWith('.') && it.name !== '.') continue;
    if (it.isDirectory()) {
      if (SKIP_DIRS.has(it.name)) continue;
      walk(path.join(dir, it.name), path.join(prefix, it.name), out);
    } else if (SOURCE_EXT.test(it.name)) {
      out.push(path.join(prefix, it.name));
    }
  }
  return out;
}

function hashId(...parts) {
  return crypto.createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 10);
}

export function scanAppSlots(appDir) {
  const slots = [];
  for (const rel of walk(appDir)) {
    const file = path.join(appDir, rel);
    const text = fs.readFileSync(file, 'utf8');
    const found = [];

    // 1. Текст между тегами: >Текст<
    for (const m of text.matchAll(/>\s*([^<>{}]{2,90}?)\s*</g)) {
      const value = m[1].replace(/\s+/g, ' ').trim();
      if (!/[A-Za-zА-Яа-яЁё]/.test(value)) continue;
      // Отсекаем код, попавший между тегами: операторы, вызовы, обращения к полям.
      if (/[;=(){}\[\]|&$`]/.test(value)) continue;
      if (/\w\.\w|\.\w+\(|=>/.test(value)) continue;
      if (value.length > 60 && !value.includes(' ')) continue;
      found.push({ kind: 'jsx-text', start: m.index + m[0].indexOf(m[1]), end: m.index + m[0].indexOf(m[1]) + m[1].length, text: value });
    }

    // 2. Атрибуты с человекочитаемым текстом.
    for (const m of text.matchAll(/\b(alt|placeholder|title|aria-label|label)\s*=\s*["']([^"'{}$]{2,90})["']/g)) {
      found.push({ kind: `attr:${m[1]}`, start: m.index + m[0].indexOf(m[2]), end: m.index + m[0].indexOf(m[2]) + m[2].length, text: m[2].trim() });
    }

    // 3. Строки в объектах: меню, кнопки, подписи в массивах данных.
    for (const m of text.matchAll(/\b(label|title|name|text|placeholder|alt)\s*:\s*['"]([^'"{}$]{2,60})['"]/g)) {
      found.push({ kind: `object:${m[1]}`, start: m.index + m[0].indexOf(m[2]), end: m.index + m[0].indexOf(m[2]) + m[2].length, text: m[2].trim() });
    }

    for (const s of found) {
      if (s.end <= s.start) continue;
      slots.push({
        id: hashId(rel, s.kind, String(s.start)),
        file: rel.split(path.sep).join('/'),
        kind: s.kind,
        start: s.start,
        end: s.end,
        text: s.text.slice(0, 120),
      });
    }
  }
  return slots;
}

// Специальные символы не должны ломать JSX/JS: текст экранируется по контексту слота.
function escapeForSlot(kind, value) {
  if (kind === 'jsx-text') return `{${JSON.stringify(value)}}`;
  if (kind.startsWith('attr:')) {
    return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  if (kind.startsWith('object:')) return JSON.stringify(value);
  return value;
}

export function applyAppSlots(srcDir, destDir, slots, content) {
  // Копируем исходники без node_modules и артефактов сборки.
  fs.mkdirSync(destDir, { recursive: true });
  for (const it of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (['node_modules', '.next', 'dist', '.git'].includes(it.name)) continue;
    fs.cpSync(path.join(srcDir, it.name), path.join(destDir, it.name), { recursive: true });
  }

  const byFile = new Map();
  for (const slot of slots) {
    const value = content?.[slot.id] ?? content?.[String(slot.id)];
    if (typeof value !== 'string' || !value.trim()) continue;
    if (!byFile.has(slot.file)) byFile.set(slot.file, []);
    byFile.get(slot.file).push({ ...slot, value: value.trim() });
  }

  const applied = [];
  for (const [rel, list] of byFile) {
    const file = path.join(destDir, rel);
    if (!fs.existsSync(file)) continue;
    let text = fs.readFileSync(file, 'utf8');
    // С конца, чтобы смещения предыдущих слотов оставались верными.
    for (const slot of list.sort((a, b) => b.start - a.start)) {
      const current = text.slice(slot.start, slot.end);
      if (current.trim() !== slot.text.trim()) continue;  // файл изменился — слот не применяем
      const escaped = escapeForSlot(slot.kind, slot.value);
      text = text.slice(0, slot.start) + escaped + text.slice(slot.end);
      applied.push({ id: slot.id, file: slot.file, kind: slot.kind, was: slot.text, now: slot.value, written: escaped });
    }
    fs.writeFileSync(file, text);
  }
  return applied;
}

export function slotCoverage(slots) {
  const kinds = new Set(slots.map((s) => s.kind));
  const hasNav = slots.some((s) => /object:(label|name|title)/.test(s.kind));
  const hasButtons = slots.some((s) => /object:(label|text)/.test(s.kind) || /jsx-text/.test(s.kind));
  return {
    total: slots.length,
    kinds: [...kinds],
    reusable: slots.length >= 8,
    // Короткие тексты (меню, кнопки, подписи) должны быть покрыты явными слотами.
    shortTextsCovered: hasNav || hasButtons,
  };
}
