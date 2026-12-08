// Dynamic design research.
//
// The catalogue is read from the canonical shared memory (ai-knowledge), not
// from a copy inside the studio. An AI agent turns the owner's brief into a
// structured design brief and ranks real candidates; the engine only imports
// templates that have source code and a licence allowing commercial use.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as cheerio from 'cheerio';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DATA = process.env.STUDIO_DATA_DIR ? path.join(process.env.STUDIO_DATA_DIR, 'media') : path.join(ROOT, 'data', 'media');
const DISCOVERED = path.join(ROOT, 'library', 'discovered');
const APPROVED = path.join(ROOT, 'library', 'approved');
const KNOWLEDGE = process.env.SAPUN_KNOWLEDGE_DIR || path.join(os.homedir(), 'Developer', 'ai-knowledge');

const ALLOWED_LICENSES = new Set(['MIT', 'Apache-2.0', 'BSD-3-Clause', 'BSD-2-Clause', 'CC0-1.0', 'CC-BY-3.0', 'CC-BY-4.0', 'ISC', 'Unlicense']);

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

export function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

/* ---------------- canonical catalog ---------------- */

export function loadCatalog() {
  const files = {
    catalog: path.join(KNOWLEDGE, 'wiki', 'design', 'design-references.md'),
    registry: path.join(KNOWLEDGE, 'wiki', 'design', 'free-template-registry', 'README.md'),
    sources: path.join(KNOWLEDGE, 'wiki', 'design', 'free-template-registry', 'SOURCES.md'),
    candidates: path.join(KNOWLEDGE, 'wiki', 'design', 'free-template-registry', 'CANDIDATES.md'),
  };
  const out = { loadedAt: new Date().toISOString(), knowledgeDir: KNOWLEDGE, files: {}, entries: [] };
  for (const [key, file] of Object.entries(files)) {
    if (!fs.existsSync(file)) { out.files[key] = { path: file, missing: true }; continue; }
    const text = fs.readFileSync(file, 'utf8');
    out.files[key] = { path: file, bytes: text.length, content_hash: sha256(text).slice(0, 12) };
    // Помимо таблиц каталог содержит обычные markdown-ссылки — берём и их.
    for (const m of text.matchAll(/\[([^\]]{2,80})\]\((https?:[^)\s]+)\)/g)) {
      out.entries.push({ source: key, name: m[1].replace(/[*`]/g, '').trim(), url: m[2], raw: m[0].slice(0, 200) });
    }
    const rows = text.split('\n').filter((l) => l.trim().startsWith('|'));
    for (const row of rows) {
      const cells = row.split('|').map((c) => c.trim()).filter(Boolean);
      if (cells.length < 2) continue;
      const link = cells.find((c) => /\[.+\]\(https?:/.test(c) || /https?:/.test(c));
      if (!link) continue;
      const url = (link.match(/\((https?:[^)]+)\)/) || link.match(/(https?:\S+)/) || [])[1];
      if (!url) continue;
      const name = (link.match(/\[([^\]]+)\]/) || [])[1] || cells[0];
      out.entries.push({ source: key, name: name.replace(/[*`]/g, '').trim(), url: url.replace(/[)]$/,''), raw: row.slice(0, 200) });
    }
  }
  return out;
}

/* ---------------- AI agent: brief + ranking ---------------- */

function deepSeekKey() {
  for (const file of [process.env.HERMES_ENV || path.join(os.homedir(), '.hermes', '.env')]) {
    if (!fs.existsSync(file)) continue;
    const line = fs.readFileSync(file, 'utf8').split('\n').find((l) => l.startsWith('DEEPSEEK_API_KEY='));
    if (line) return line.split('=').slice(1).join('=').trim().replace(/^"|"$/g, '');
  }
  return process.env.DEEPSEEK_API_KEY || '';
}

async function askJson(system, user, { timeout = 60000 } = {}) {
  const key = deepSeekKey();
  if (!key) throw new Error('Нет ключа DeepSeek — агент недоступен');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(process.env.STUDIO_DEEPSEEK_CHAT_URL || 'https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: process.env.STUDIO_DEEPSEEK_MODEL || 'deepseek-chat',
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        response_format: { type: 'json_object' },
        temperature: 0.2,
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`Агент ответил ${res.status}`);
    const data = await res.json();
    return JSON.parse(data.choices?.[0]?.message?.content || '{}');
  } finally { clearTimeout(timer); }
}

export async function understandBrief(brief) {
  const system = 'Ты дизайн-исследователь SAPUN. По описанию задачи сформулируй структурированный дизайн-бриф. Отвечай только JSON.';
  const user = `Задача: "${brief}"\n\nВерни JSON: {"theme": "...", "audience": "...", "sections": ["..."], "aesthetic": ["..."], "queries": ["поисковые фразы на английском для поиска шаблонов"], "avoid": ["..."]}. 4-6 queries, конкретных: вертикаль + тип шаблона + tech.`;
  try {
    const d = await askJson(system, user);
    return {
      theme: String(d.theme || brief),
      audience: String(d.audience || ''),
      sections: Array.isArray(d.sections) ? d.sections.slice(0, 10).map(String) : [],
      aesthetic: Array.isArray(d.aesthetic) ? d.aesthetic.slice(0, 8).map(String) : [],
      queries: Array.isArray(d.queries) ? d.queries.slice(0, 6).map(String) : [],
      avoid: Array.isArray(d.avoid) ? d.avoid.slice(0, 5).map(String) : [],
      byAi: true,
    };
  } catch (err) {
    const words = brief.toLowerCase().split(/[^a-zа-я0-9]+/).filter((w) => w.length > 3).slice(0, 5);
    return { theme: brief, audience: '', sections: [], aesthetic: [], queries: words.map((w) => `${w} website template`), avoid: [], byAi: false, error: err.message };
  }
}

/* ---------------- real sources ---------------- */

async function fetchText(url, { timeout = 20000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { 'user-agent': 'SAPUN-Design-Engine/1.0' } });
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    return await res.text();
  } finally { clearTimeout(timer); }
}

async function fetchJson(url, { timeout = 20000 } = {}) {
  return JSON.parse(await fetchText(url, { timeout }));
}

export async function html5upCandidates() {
  const html = await fetchText('https://html5up.net/');
  const slugs = [...html.matchAll(/href="\/([a-z0-9-]+)\/download"/g)].map((m) => m[1]);
  const unique = [...new Set(slugs)];
  const out = [];
  for (const slug of unique) {
    let meta = '';
    try {
      const page = await fetchText(`https://html5up.net/${slug}`);
      const title = (page.match(/<title>([^<]+)<\/title>/) || [])[1] || '';
      const desc = (page.match(/<meta name="description" content="([^"]+)"/) || [])[1] || '';
      const heads = [...page.matchAll(/<h[12][^>]*>([^<]{3,90})<\/h[12]>/g)].map((m) => m[1].trim()).slice(0, 5);
      meta = `${title} ${desc} ${heads.join(' · ')}`.replace(/\s+/g, ' ').slice(0, 400);
    } catch { /* описание необязательно */ }
    out.push({ id: `html5up-${slug}`, source: 'html5up', sourceName: 'HTML5 UP', name: slug, url: `https://html5up.net/${slug}`, download: `https://html5up.net/${slug}/download`, license: 'CC-BY-3.0', kind: 'full-template', meta });
  }
  return out;
}

export async function startBootstrapCandidates() {
  const repos = await fetchJson('https://api.github.com/search/repositories?q=org:StartBootstrap&per_page=100');
  return (repos.items || [])
    .filter((r) => (r.license?.spdx_id || '') === 'MIT')
    .map((r) => ({
      id: `sb-${r.name.replace(/^startbootstrap-/, '')}`,
      source: 'startbootstrap', sourceName: 'Start Bootstrap',
      name: r.name.replace(/^startbootstrap-/, ''), url: r.html_url,
      download: `https://github.com/${r.full_name}/archive/refs/heads/master.zip`,
      license: 'MIT', kind: 'full-template',
      meta: `${r.description || ''} ★${r.stargazers_count}`.slice(0, 300),
    }));
}

export async function githubTopicalCandidates(brief) {
  const base = (brief.queries?.length ? brief.queries : [brief.theme]).slice(0, 3);
  const queries = [...base.map((q) => `${q} language:HTML`), ...base.slice(0, 1)];
  const seen = new Map();
  for (const q of queries) {
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&per_page=8`;
    let data;
    try { data = await fetchJson(url); } catch { continue; }
    for (const r of data.items || []) {
      const spdx = r.license?.spdx_id || '';
      if (!ALLOWED_LICENSES.has(spdx)) continue;
      if ((r.stargazers_count || 0) < 10) continue;
      if (seen.has(r.full_name)) continue;
      seen.set(r.full_name, {
        id: `gh-${r.full_name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`,
        source: 'github', sourceName: 'GitHub', name: r.name, url: r.html_url,
        download: `https://github.com/${r.full_name}/archive/refs/heads/${r.default_branch}.zip`,
        license: spdx, kind: 'full-template', stars: r.stargazers_count,
        meta: `${r.description || ''} · ${r.language || ''} ★${r.stargazers_count}`.slice(0, 300),
      });
    }
  }
  return [...seen.values()];
}

async function hasStaticEntry(repoUrl) {
  const m = repoUrl.match(/github\.com\/([^/]+)\/([^/]+)/);
  if (!m) return false;
  const [, owner, repo] = m;
  for (const dir of ['', 'dist/']) {
    try {
      const url = `https://api.github.com/repos/${owner}/${repo}/contents/${dir}`;
      const data = await fetchJson(url);
      if (Array.isArray(data) && data.some((f) => /\.html?$/i.test(f.name))) return true;
    } catch { /* нет такого каталога */ }
  }
  return false;
}


/* ---------------- sources derived from the canonical catalogue ---------------- */

const ADAPTERS = {
  'html5up.net': { id: 'html5up', name: 'HTML5 UP', run: () => html5upCandidates() },
  'startbootstrap.com': { id: 'startbootstrap', name: 'Start Bootstrap', run: () => startBootstrapCandidates() },
  'tailwindtoolbox.com': { id: 'tailwindtoolbox', name: 'TailwindToolbox', run: () => githubOrgCandidates('TailwindToolbox', 'TailwindToolbox') },
  'flowbite.com': { id: 'flowbite', name: 'Flowbite', run: () => githubOrgCandidates('themesberg', 'Flowbite', { repoFilter: /flowbite$/i }) },
  'preline.co': { id: 'preline', name: 'Preline UI', run: () => githubOrgCandidates('htmlstreamofficial', 'Preline', { repoFilter: /preline/i }) },
  'ui.shadcn.com': { id: 'shadcn', name: 'shadcn/ui', run: () => githubOrgCandidates('shadcn-ui', 'shadcn/ui', { repoFilter: /^ui$/i }) },
};

async function githubOrgCandidates(org, label, { repoFilter = null } = {}) {
  const repos = await fetchJson(`https://api.github.com/search/repositories?q=org:${org}&per_page=100`);
  return (repos.items || [])
    .filter((r) => ALLOWED_LICENSES.has(r.license?.spdx_id || ''))
    .filter((r) => (repoFilter ? repoFilter.test(r.name) : true))
    .slice(0, 40)
    .map((r) => ({
      id: `${org}-${r.name}`.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      source: org.toLowerCase(), sourceName: label,
      name: r.name, url: r.html_url,
      download: `https://github.com/${r.full_name}/archive/refs/heads/${r.default_branch}.zip`,
      license: r.license.spdx_id, kind: 'component-library', stars: r.stargazers_count,
      meta: `${r.description || ''} ★${r.stargazers_count}`.slice(0, 300),
    }));
}

async function repoCandidate(owner, repo) {
  const r = await fetchJson(`https://api.github.com/repos/${owner}/${repo}`);
  if (!ALLOWED_LICENSES.has(r.license?.spdx_id || '')) return [];
  return [{
    id: `${owner}-${repo}`.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    source: 'github-repo', sourceName: `${owner}/${repo}`, name: r.name, url: r.html_url,
    download: `https://github.com/${r.full_name}/archive/refs/heads/${r.default_branch}.zip`,
    license: r.license.spdx_id, kind: 'full-template', stars: r.stargazers_count,
    meta: `${r.description || ''} ★${r.stargazers_count}`.slice(0, 300),
  }];
}

export function sourcesFromCatalog() {
  const catalog = loadCatalog();
  const registry = readJson(path.join(ROOT, 'library', 'registry', 'sources.json'), { sources: [] });
  const entries = [...catalog.entries];
  for (const s of registry.sources) {
    if (!s.code) continue;
    entries.push({ source: 'registry', name: s.name, url: s.repo || s.url });
  }
  const seen = new Map();
  for (const entry of entries) {
    let host = '';
    try { host = new URL(entry.url).host; } catch { continue; }
    let adapter = ADAPTERS[host];
    let repo = null;
    const gh = entry.url.match(/github\.com\/([^/]+)\/([^/\s]+)/);
    if (!adapter && gh) {
      const owner = gh[1];
      const name = gh[2].replace(/\.git$/, '');
      if (/^(GreatStackDev|thefrontkit)$/i.test(owner)) repo = { owner, repo: name };
      else if (/^StartBootstrap$/i.test(owner)) adapter = ADAPTERS['startbootstrap.com'];
      else repo = { owner, repo: name };
    }
    const id = adapter ? adapter.id : repo ? `${repo.owner}/${repo.repo}`.toLowerCase() : null;
    if (!id || seen.has(id)) continue;
    seen.set(id, {
      id,
      name: adapter ? adapter.name : `${repo.owner}/${repo.repo}`,
      kind: adapter ? 'adapter' : 'repo',
      catalogSource: entry.source,
      catalogName: entry.name,
      url: entry.url,
    });
  }
  return [...seen.values()];
}

export async function collectFromCatalog(brief) {
  const sources = sourcesFromCatalog();
  const out = [];
  const errors = [];
  for (const src of sources) {
    try {
      if (src.kind === 'adapter') {
        const adapter = Object.values(ADAPTERS).find((a) => a.id === src.id);
        if (!adapter) continue;
        out.push(...await adapter.run());
      } else {
        const [owner, repo] = src.id.split('/');
        out.push(...await repoCandidate(owner, repo));
      }
    } catch (err) { errors.push({ source: src.name, error: err.message }); }
  }
  // Тематический поиск GitHub остаётся частью живого поиска, а не отдельным «источником».
  try { out.push(...await githubTopicalCandidates(brief)); } catch (err) { errors.push({ source: 'github search', error: err.message }); }
  return { candidates: out, sources, errors };
}

export async function collectCandidates(brief) {
  const { candidates, sources, errors } = await collectFromCatalog(brief);
  const list = candidates.filter((c) => !c.error);
  // Тематические находки из GitHub берём только если шаблон статический: иначе его нельзя показать без сборки.
  const topical = list.filter((c) => c.source === 'github');
  for (const c of topical.slice(0, 6)) c.static = await hasStaticEntry(c.url);
  const result = list.filter((c) => c.source !== 'github' || c.static);
  result.sources = sources;
  result.errors = errors;
  return result;
}

export async function rankCandidates(brief, candidates) {
  const stop = new Set(['template', 'website', 'site', 'html', 'css', 'the', 'and', 'for', 'with', 'page', 'modern', 'free', 'landing', 'react', 'next', 'nextjs', 'tailwind', 'language', 'ui', 'design']);
  const words = [...new Set(`${brief.theme} ${brief.audience || ''} ${(brief.queries || []).join(' ')}`.toLowerCase().split(/[^a-zа-я0-9]+/).filter((w) => w.length > 2 && !stop.has(w)))];
  const score = (c) => {
    const hay = `${c.name} ${c.meta || ''}`.toLowerCase();
    return words.reduce((n, w) => n + (hay.includes(w) ? 1 : 0), 0);
  };
  const scored = candidates.map((c) => ({ ...c, score: score(c) }));
  const topical = scored.filter((c) => c.source === 'github').sort((a, b) => b.score - a.score || (b.stars || 0) - (a.stars || 0));
  const sb = scored.filter((c) => c.source === 'startbootstrap').sort((a, b) => b.score - a.score);
  const h5 = scored.filter((c) => c.source === 'html5up').sort((a, b) => b.score - a.score);
  // Пул: сначала тематические совпадения, затем по представителю каждого семейства.
  const pool = [];
  const push = (c) => { if (c && !pool.find((x) => x.id === c.id) && pool.length < 50) pool.push(c); };
  [...topical.slice(0, 12), ...sb.slice(0, 12), ...h5.slice(0, 12)].forEach(push);
  [...scored].sort((a, b) => b.score - a.score).slice(0, 24).forEach(push);
  const top = pool.map((c, i) => `${i}. [${c.source}] ${c.name}${c.score ? ` (совпадений: ${c.score})` : ''} — ${c.meta || 'без описания'}`).join('\n');
  const system = 'Ты помогаешь выбрать готовые шаблоны под задачу. Отвечай только JSON.';
  const user = `Задача: ${brief.theme}. Аудитория: ${brief.audience}. Нужные секции: ${brief.sections.join(', ')}. Эстетика: ${brief.aesthetic.join(', ')}.\n\nКандидаты:\n${top}\n\nОтбери до 6 наиболее подходящих. Верни {"picks":[{"index":0,"reason":"почему подходит, одна фраза"}]}. Только те, что действительно подходят по вертикали и типу страницы. Вертикаль важнее общего качества: шаблон агентства недвижимости полезнее универсального корпоративного.`;
  try {
    const d = await askJson(system, user, { timeout: 90000 });
    const picked = (d.picks || []).map((p) => ({ ...pool[p.index], reason: String(p.reason || '') })).filter((c) => c?.id);
    // Не более двух шаблонов одного источника — иначе сравнение теряет смысл.
    const perSource = new Map();
    const picks = picked.filter((c) => {
      const n = perSource.get(c.source) || 0;
      if (n >= 2) return false;
      perSource.set(c.source, n + 1);
      return true;
    });
    if (picks.length) return picks;
  } catch { /* детерминированный отбор ниже */ }
  return pool.slice(0, 4).map((c) => ({ ...c, reason: 'отобран по совпадению ключевых слов' }));
}

/* ---------------- import ---------------- */

function slugify(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'template';
}

export async function importCandidate(candidate, { browser, force = false } = {}) {
  const id = slugify(candidate.id || candidate.name);
  const approvedFile = path.join(APPROVED, `discovered-${id}.json`);
  if (fs.existsSync(approvedFile) && !force) {
    throw new Error('Этот шаблон уже утверждён — повторный импорт перезаписал бы утверждённые ресурсы. Нужна новая версия или снятие утверждения.');
  }
  const dir = path.join(DATA, 'discovered', id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'de-import-'));

  const zipFile = path.join(tmp, 'template.zip');
  const res = await fetch(candidate.download, { headers: { 'user-agent': 'SAPUN-Design-Engine/1.0' } });
  if (!res.ok) throw new Error(`Не удалось скачать шаблон: ${res.status}`);
  fs.writeFileSync(zipFile, Buffer.from(await res.arrayBuffer()));
  execFileSync('unzip', ['-q', '-o', zipFile, '-d', path.join(tmp, 'src')], { stdio: 'pipe' });

  const root = path.join(tmp, 'src');
  const entries = fs.readdirSync(root);
  const base = entries.length === 1 && fs.statSync(path.join(root, entries[0])).isDirectory() ? path.join(root, entries[0]) : root;
  const findIndex = (d, depth = 0) => {
    const items = fs.readdirSync(d, { withFileTypes: true });
    for (const it of items) if (it.isFile() && it.name === 'index.html') return path.join(d, it.name);
    if (depth >= 2) return null;
    const preferred = ['home.html', 'default.html', 'main.html'];
    for (const name of preferred) {
      const hit = items.find((it) => it.isFile() && it.name.toLowerCase() === name);
      if (hit) return path.join(d, hit.name);
    }
    for (const it of items) if (it.isDirectory() && !['node_modules', '.git'].includes(it.name)) { const hit = findIndex(path.join(d, it.name), depth + 1); if (hit) return hit; }
    const anyHtml = items.find((it) => it.isFile() && /\.html?$/i.test(it.name));
    return anyHtml ? path.join(d, anyHtml.name) : null;
  };
  const indexFile = findIndex(base, 0);
  if (!indexFile) throw new Error('В шаблоне нет статической index.html — такой шаблон нельзя показать без сборки');
  const siteRoot = path.dirname(indexFile);
  fs.cpSync(siteRoot, dir, { recursive: true });

  const licenseText = (() => {
    for (const name of ['LICENSE', 'LICENSE.txt', 'LICENSE.md', 'license.txt']) {
      const f = path.join(base, name);
      if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').slice(0, 4000);
    }
    return '';
  })();
  if (!licenseText && candidate.source !== 'github') throw new Error('В шаблоне нет файла лицензии — импорт запрещён');

  const files = [];
  const walk = (d, prefix = '') => {
    for (const it of fs.readdirSync(d, { withFileTypes: true })) {
      const rel = path.join(prefix, it.name);
      if (it.isFile()) files.push(rel);
      else if (it.isDirectory()) walk(path.join(d, it.name), rel);
    }
  };
  walk(dir);
  const manifest = files.map((f) => ({ file: f, hash: sha256(fs.readFileSync(path.join(dir, f))) }));

  const record = {
    id,
    title: candidate.name,
    source: { label: candidate.sourceName, url: candidate.url, license: candidate.license },
    sourceId: candidate.source,
    reason: candidate.reason || '',
    meta: candidate.meta || '',
    importedAt: new Date().toISOString(),
    entry: path.relative(dir, path.join(dir, path.relative(siteRoot, indexFile))),
    files: manifest.slice(0, 400),
    fileCount: manifest.length,
    bundleHash: sha256(manifest.map((m) => `${m.file}:${m.hash}`).join('\n')),
    licenseSnippet: licenseText.slice(0, 400),
    shots: {},
  };
  writeJson(path.join(DISCOVERED, `${id}.json`), record);

  if (browser) record.shots = await captureShots(id, browser);
  writeJson(path.join(DISCOVERED, `${id}.json`), record);
  fs.rmSync(tmp, { recursive: true, force: true });
  return record;
}

export function isolatedOrigin() {
  const port = Number(process.env.STUDIO_ISOLATED_PORT || (Number(process.env.PORT || 4199) + 2));
  return `http://127.0.0.1:${port}`;
}

export async function captureShots(id, browser) {
  const url = `${isolatedOrigin()}/${id}/index.html`;
  const shots = {};
  const page = await browser.newPage();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const height = await page.evaluate(() => Math.ceil([...document.body.querySelectorAll('*')].reduce((m, e) => Math.max(m, e.getBoundingClientRect().bottom + scrollY), 0)));
    await page.setViewportSize({ width, height: Math.max(320, Math.min(height + 8, 4000)) });
    await page.waitForTimeout(400);
    const name = `${id}-${width}.png`;
    await page.screenshot({ path: path.join(DATA, 'discovered', name) });
    shots[width === 1440 ? 'desktop' : 'mobile'] = `/media/discovered/${name}`;
  }
  await page.close();
  return shots;
}

export function registerBuiltApp(candidate, preview) {
  const id = slugify(candidate.id || candidate.name);
  const dir = path.join(DATA, 'previews', id);
  const files = [];
  const walk = (d, prefix = '') => {
    for (const it of fs.readdirSync(d, { withFileTypes: true })) {
      if (['node_modules', '.next', '.git', 'dist'].includes(it.name)) continue;
      const rel = path.join(prefix, it.name);
      if (it.isFile()) files.push({ file: rel, hash: sha256(fs.readFileSync(path.join(d, it.name))) });
      else if (it.isDirectory()) walk(path.join(d, it.name), rel);
    }
  };
  try { walk(dir); } catch { /* частичная копия */ }
  const record = {
    id,
    kind: 'app',
    title: candidate.name,
    source: { label: candidate.sourceName, url: candidate.url, license: candidate.license },
    sourceId: candidate.source,
    reason: candidate.reason || '',
    meta: candidate.meta || '',
    importedAt: new Date().toISOString(),
    framework: preview.framework,
    previewUrl: preview.url,
    entry: null,
    files: files.slice(0, 400),
    fileCount: files.length,
    bundleHash: sha256(files.map((f) => `${f.file}:${f.hash}`).join('\n')),
    licenseSnippet: '',
    shots: preview.shots || {},
  };
  writeJson(path.join(DISCOVERED, `${id}.json`), record);
  return record;
}

export function approveDiscovered(id, { by = 'owner' } = {}) {
  const record = readJson(path.join(DISCOVERED, `${id}.json`), null);
  if (!record) throw new Error('Найденный шаблон не найден');
  const dir = path.join(DATA, 'discovered', id);
  const walk = (d, prefix = '') => {
    const out = [];
    for (const it of fs.readdirSync(d, { withFileTypes: true })) {
      const rel = path.join(prefix, it.name);
      if (it.isFile()) out.push({ file: rel, hash: sha256(fs.readFileSync(path.join(d, it.name))) });
      else if (it.isDirectory()) out.push(...walk(path.join(d, it.name), rel));
    }
    return out;
  };
  const files = walk(dir);
  const entryRel = record.entry || 'index.html';
  let slots = [];
  try { slots = extractSlots(fs.readFileSync(path.join(dir, entryRel), 'utf8')); } catch { /* входной файл мог не сохраниться */ }
  const frozen = {
    id: `discovered-${id}`,
    kind: 'discovered-template',
    title: record.title,
    source: record.source,
    approvedBy: by,
    approvedAt: new Date().toISOString(),
    bundleHash: sha256(files.map((f) => `${f.file}:${f.hash}`).join('\n')),
    files,
    fileCount: files.length,
    shots: record.shots,
    entry: entryRel,
    slots,
    protects: ['HTML', 'CSS', 'шрифты', 'изображения', 'скрипты и прочие ресурсы шаблона'],
  };
  writeJson(path.join(APPROVED, `${frozen.id}.json`), frozen);
  const index = readJson(path.join(APPROVED, 'index.json'), { items: [] });
  const items = index.items.filter((x) => x.id !== frozen.id);
  items.push({ id: frozen.id, title: frozen.title, category: 'discovered', source: record.source?.label, license: record.source?.license, approvedAt: frozen.approvedAt, htmlHash: frozen.bundleHash });
  writeJson(path.join(APPROVED, 'index.json'), { items });
  return frozen;
}

export function verifyDiscovered(id) {
  const frozen = readJson(path.join(APPROVED, `discovered-${id}.json`), null);
  if (!frozen) throw new Error('Шаблон не утверждён');
  const dir = path.join(DATA, 'discovered', id);
  const changed = [];
  for (const f of frozen.files) {
    const file = path.join(dir, f.file);
    if (!fs.existsSync(file)) { changed.push({ file: f.file, problem: 'удалён' }); continue; }
    if (sha256(fs.readFileSync(file)) !== f.hash) changed.push({ file: f.file, problem: 'изменён' });
  }
  return { ok: changed.length === 0, checked: frozen.files.length, changed };
}


/* ---------------- slots and reusable composition ---------------- */

export function extractSlots(html) {
  const $ = cheerio.load(html);
  const slots = [];
  $('h1,h2,h3,h4,p,li,button,a').each((i, el) => {
    const node = $(el);
    if (node.children().length) return;            // берём только листовые узлы
    const text = node.text().trim().replace(/\s+/g, ' ');
    if (text.length < 12) return;
    if (node.closest('script,style,noscript').length) return;
    slots.push({ index: slots.length, tag: el.tagName.toLowerCase(), text: text.slice(0, 180) });
  });
  return slots;
}

function applySlots(html, content) {
  const $ = cheerio.load(html);
  const slots = extractSlots(html);
  const stretched = [];
  let applied = 0;
  let i = 0;
  $('h1,h2,h3,h4,p,li,button,a').each((_, el) => {
    const node = $(el);
    if (node.children().length) return;
    const text = node.text().trim().replace(/\s+/g, ' ');
    if (text.length < 12 || node.closest('script,style,noscript').length) return;
    const value = content?.[i] ?? content?.[String(i)];
    i += 1;
    if (typeof value === 'string' && value.trim()) {
      const length = value.trim().length;
      // Короткие элементы (ссылки, кнопки) не выдерживают длинную подпись — это признак
      // того, что композиция не подходит под содержание.
      if (['a', 'button'].includes(el.tagName.toLowerCase()) && length > text.length * 2.2 + 6) {
        stretched.push({ index: i, tag: el.tagName.toLowerCase(), was: text.slice(0, 40), now: value.trim().slice(0, 40) });
      }
      node.text(value.trim());
      applied += 1;
    }
  });
  return { html: $.html(), slots, applied, stretched };
}

export function composeDiscovered(id, content) {
  const frozen = readJson(path.join(APPROVED, `discovered-${id}.json`), null);
  if (!frozen) throw new Error('Шаблон не утверждён — сборка возможна только из утверждённой версии');
  const integrity = verifyDiscovered(id);
  if (!integrity.ok) throw new Error(`Утверждённые ресурсы изменены: ${integrity.changed.map((c) => c.file).join(', ')}`);
  const srcDir = path.join(DATA, 'discovered', id);
  const entryRel = frozen.entry || 'index.html';
  const entryFile = path.join(srcDir, entryRel);
  if (!fs.existsSync(entryFile)) throw new Error('В утверждённом шаблоне нет входного файла');
  const key = sha256(JSON.stringify(content || {})).slice(0, 12);
  const outRel = path.join('composed', `${id}-${key}`);
  const outDir = path.join(DATA, 'discovered', outRel);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.cpSync(srcDir, outDir, { recursive: true });
  const { html, slots, applied, stretched } = applySlots(fs.readFileSync(entryFile, 'utf8'), content);
  fs.writeFileSync(path.join(outDir, entryRel), html);
  return {
    id: `discovered-${id}`,
    title: frozen.title,
    url: `/${outRel.split(path.sep).join('/')}/${entryRel.split(path.sep).join('/')}`,
    slots: slots.length,
    applied,
    stretched,
    key,
    source: frozen.source,
  };
}

export function listDiscovered() {
  if (!fs.existsSync(DISCOVERED)) return [];
  return fs.readdirSync(DISCOVERED)
    .filter((f) => f.endsWith('.json'))
    .map((f) => readJson(path.join(DISCOVERED, f), null))
    .filter(Boolean)
    .sort((a, b) => (b.importedAt || '').localeCompare(a.importedAt || ''));
}

export function researchStatus() {
  return { catalog: loadCatalog().files, knowledgeDir: KNOWLEDGE, discovered: listDiscovered().length, isolatedOrigin: isolatedOrigin(), sources: sourcesFromCatalog() };
}
