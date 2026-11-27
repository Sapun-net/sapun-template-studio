import { githubAdapter } from './adapters/github.js';
import { templatemoAdapter } from './adapters/templatemo.js';
import { html5upAdapter } from './adapters/html5up.js';
import { curatedAdapter } from './adapters/curated.js';
import { normalizeUrl, nowIso } from '../util.js';

export const ADAPTERS = [githubAdapter, templatemoAdapter, html5upAdapter, curatedAdapter];

function dedupeKey(c) {
  return normalizeUrl(c.repo_url) || normalizeUrl(c.demo_url) || `${c.source}:${c.source_key}`;
}

export async function runSearch(brief, { log = () => {}, adapters = ADAPTERS } = {}) {
  const sources = {};
  const all = [];
  const started = Date.now();

  await Promise.all(adapters.map(async (adapter) => {
    const t0 = Date.now();
    try {
      const result = await adapter.search(brief, { log });
      const candidates = (result.candidates || []).filter((c) => c && c.name && (c.repo_url || c.demo_url));
      sources[adapter.id] = {
        id: adapter.id,
        label: adapter.label,
        status: result.meta?.skipped ? 'skipped' : 'ok',
        note: result.meta?.skipped || '',
        count: candidates.length,
        errors: result.errors || [],
        meta: result.meta || {},
        ms: Date.now() - t0,
      };
      all.push(...candidates);
    } catch (err) {
      sources[adapter.id] = {
        id: adapter.id,
        label: adapter.label,
        status: 'error',
        count: 0,
        errors: [err.message],
        meta: {},
        ms: Date.now() - t0,
      };
      log(adapter.id, `Источник недоступен: ${err.message}`);
    }
  }));

  const byKey = new Map();
  for (const c of all) {
    const key = dedupeKey(c);
    const prev = byKey.get(key);
    if (!prev || (c.score || 0) > (prev.score || 0)) {
      byKey.set(key, c);
    } else if (prev) {
      prev.pages = [...new Set([...(prev.pages || []), ...(c.pages || [])])];
      prev.detected = [...new Set([...(prev.detected || []), ...(c.detected || [])])];
    }
  }

  const visualRank = (c) => (c.raw?.demo_verified ? 2 : 0) + (c.demo_url ? 1 : 0);
  const candidates = [...byKey.values()]
    .filter((c) => (c.score || 0) >= 15)
    .sort((a, b) => visualRank(b) - visualRank(a)
      || (b.pages?.length || 0) - (a.pages?.length || 0)
      || (b.score || 0) - (a.score || 0)
      || (b.stars || 0) - (a.stars || 0))
    .slice(0, 36);

  log('search', `Итог: ${candidates.length} уникальных кандидатов из ${all.length} результатов за ${((Date.now() - started) / 1000).toFixed(1)} с`);
  return { candidates, sources, finished_at: nowIso() };
}
