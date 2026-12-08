import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '../src/db.js';

/**
 * Группировка замечаний аудита по системным причинам.
 * Читает уже сохранённый аудит и пишет markdown-отчёт: правило, сколько раз,
 * на каких страницах, какие селекторы повторяются, что это значит системно.
 *
 *   node scripts/audit-report.mjs <projectId> [outFile]
 */

const projectId = process.argv[2];
const outFile = process.argv[3] || 'docs/AUDIT-2026-12-08.md';
if (!projectId) {
  console.error('usage: node scripts/audit-report.mjs <projectId> [outFile]');
  process.exit(1);
}

const db = getDb();
const audit = db.prepare("SELECT * FROM audits WHERE project_id = ? AND status = 'done' ORDER BY created_at DESC LIMIT 1").get(projectId);
if (!audit) {
  console.error('нет завершённого аудита');
  process.exit(1);
}
const findings = db.prepare('SELECT * FROM findings WHERE audit_id = ?').all(audit.id).map((f) => ({
  ...f,
  rule: f.rule_id,
  measured: JSON.parse(f.measured_json || '{}'),
  expected: JSON.parse(f.expected_json || '{}'),
}));
const summary = JSON.parse(audit.summary_json || '{}');

const by = (key) => {
  const map = new Map();
  for (const f of findings) map.set(f[key], (map.get(f[key]) || 0) + 1);
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
};

const RULE_TITLE = {
  C1: 'Типографика однотипных заголовков',
  C2: 'Границы и ширина секций',
  C3: 'Вертикальное выравнивание соседних блоков',
  C4: 'Слишком узкая колонка текста',
  C5: 'Тап-таргеты',
  C6: 'Переносы и последняя строка',
  C7: 'Анатомия карточек',
  C8: 'Отступы внутри секции',
  D1: 'Контраст текста',
  D3: 'Битые изображения',
  D4: 'Размер интерактивных элементов',
  D5: 'Контраст управляющих элементов',
  D6: 'Alt у изображений',
  R1: 'Длина строки',
  R15: 'Визуальная регрессия',
};

const SIGNATURE = (f) => {
  const sel = f.selector || '';
  // роль элемента по окружению
  if (/footer/.test(sel)) return 'footer';
  if (/\bheader\b/.test(sel)) return 'header';
  if (/article/.test(sel)) return 'карточка услуги';
  if (/section-intro-wide/.test(sel)) return 'вводный абзац раздела';
  if (/summary|details/.test(sel)) return 'аккордеон услуг';
  if (/nav|menu/.test(sel)) return 'навигация';
  if (/button|role="button"/.test(sel)) return 'кнопка';
  if (/\bp\b/.test(sel)) return 'абзац';
  return f.rule;
};

const groups = new Map();
for (const f of findings) {
  const key = `${f.rule}|${SIGNATURE(f)}`;
  const g = groups.get(key) || { rule: f.rule, where: SIGNATURE(f), count: 0, routes: new Set(), examples: [], classes: {} };
  g.count += 1;
  g.routes.add(f.route);
  g.classes[f.class] = (g.classes[f.class] || 0) + 1;
  if (g.examples.length < 2) g.examples.push({ selector: f.selector, reason: f.reason, route: f.route, viewport: f.viewport });
  groups.set(key, g);
}
const rows = [...groups.values()].sort((a, b) => b.count - a.count);

const lines = [];
lines.push(`# Аудит оформления sapun.net — ${new Date().toISOString().slice(0, 10)}`);
lines.push('');
lines.push(`Аудит: \`${audit.id}\` · цель \`${audit.target_url}\` · правил: ${summary.ruleset} · ячеек: ${summary.cells} (сбоев: ${summary.failedCells})`);
lines.push('');
lines.push(`Всего замечаний: **${summary.findings}** — дефекты ${summary.byClass?.defect || 0}, отклонения ${summary.byClass?.deviation || 0}, рекомендации ${summary.byClass?.recommendation || 0}.`);
lines.push('');
lines.push('## По правилам');
lines.push('');
lines.push('| Правило | Что проверяет | Замечаний | Страниц |');
lines.push('| --- | --- | --- | --- |');
for (const [rule, count] of by('rule')) {
  const pages = new Set(findings.filter((f) => f.rule === rule).map((f) => f.route)).size;
  lines.push(`| ${rule} | ${RULE_TITLE[rule] || ''} | ${count} | ${pages} |`);
}
lines.push('');
lines.push('## Системные группы');
lines.push('');
lines.push('| Правило | Где | Раз | Страниц | Пример |');
lines.push('| --- | --- | --- | --- | --- |');
for (const r of rows) {
  const ex = r.examples[0];
  lines.push(`| ${r.rule} · ${RULE_TITLE[r.rule] || ''} | ${r.where} | ${r.count} | ${r.routes.size} | \`${(ex.selector || '').slice(-46)}\` |`);
}
lines.push('');
lines.push('## Примеры по группам');
lines.push('');
for (const r of rows.slice(0, 12)) {
  lines.push(`### ${r.rule} · ${r.where} — ${r.count}`);
  for (const e of r.examples) lines.push(`- \`${e.selector}\` — ${e.reason} (${e.route}, ${e.viewport}px)`);
  lines.push('');
}

fs.writeFileSync(outFile, lines.join('\n'));
console.log(`written ${outFile}`);
console.log(JSON.stringify({ total: findings.length, groups: rows.length, byRule: Object.fromEntries(by('rule')) }, null, 1));
