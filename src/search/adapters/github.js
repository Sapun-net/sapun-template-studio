import { fetchJson, fetchText, execFileP, normalizeUrl } from '../../util.js';
import { scoreCandidate } from '../../brief.js';

const PERMISSIVE = new Set(['mit', 'apache-2.0', 'bsd-2-clause', 'bsd-3-clause', 'isc', 'unlicense', 'cc0-1.0', '0bsd', 'wtfpl', 'zlib', 'bsl-1.0']);
const WEAK = new Set(['mpl-2.0', 'lgpl-2.1', 'lgpl-3.0', 'epl-2.0', 'cc-by-4.0', 'cc-by-3.0', 'cc-by-sa-4.0']);
const STRONG = new Set(['gpl-2.0', 'gpl-3.0', 'agpl-3.0']);

const PAGE_PATTERNS = [
  ['home', /^(?:(?:.*\/)?app\/(?:\([^/]+\)\/)*(?:page|(?:.*\/)?home(?:\/.*)?\/page)|(?:src\/)?pages\/index|index)\.(jsx?|tsx?|html?|php)$/i],
  ['catalogue', /(^|\/)(shop|store|products?|catalog|catalogue|collections?|categories?|search)(\/|\.|-|_|$)/i],
  ['product', /(^|\/)(product|products?|item|pdp)(\/|\.|-|_|$)|\[(slug|id|handle)\]/i],
  ['cart', /(^|\/)cart(\/|\.|-|_|$)/i],
  ['checkout', /(^|\/)checkout(\/|\.|-|_|$)/i],
  ['about', /(^|\/)about(\/|\.|-|_|$)/i],
  ['contact', /(^|\/)contact(\/|\.|-|_|$)/i],
  ['blog', /(^|\/)(blog|news|articles?)(\/|\.|-|_|$)/i],
  ['admin', /(^|\/)(admin|dashboard)(\/|\.|-|_|$)/i],
  ['auth', /(^|\/)(login|signin|sign-in|register|signup)(\/|\.|-|_|$)/i],
  ['wishlist', /(^|\/)(wishlist|favorites?)(\/|\.|-|_|$)/i],
];

const FEATURE_PATTERNS = [
  ['catalogue', /(^|\/)(shop|store|products?|catalog|collections?)(\/|\.|-|_|$)/i],
  ['search', /search/i],
  ['filters', /filter/i],
  ['cart', /(^|\/)cart(\/|\.|-|_|$)/i],
  ['checkout', /checkout/i],
  ['i18n', /(^|\/)(locales?|i18n|translations?|messages)(\/|\.|-|_|$)/i],
  ['admin', /(^|\/)(admin|dashboard)(\/|\.|-|_|$)/i],
  ['reviews', /review/i],
  ['wishlist', /wishlist|favorite/i],
  ['auth', /(^|\/)(login|signin|register|auth)(\/|\.|-|_|$)/i],
  ['blog', /(^|\/)(blog|news)(\/|\.|-|_|$)/i],
];

let tokenCache;

async function githubToken() {
  if (tokenCache !== undefined) return tokenCache;
  try {
    const { stdout } = await execFileP('gh', ['auth', 'token'], { timeout: 8000 });
    tokenCache = stdout.trim() || null;
  } catch {
    tokenCache = null;
  }
  return tokenCache;
}

export function classifyLicense(spdx) {
  const s = String(spdx || '').toLowerCase();
  if (PERMISSIVE.has(s)) return 'permissive';
  if (WEAK.has(s)) return 'weak-copyleft';
  if (STRONG.has(s)) return 'strong-copyleft';
  return 'unknown';
}

function repoQueries(brief) {
  const q = [];
  if (brief.wants_ecommerce) {
    q.push('ecommerce template in:name,description,topics archived:false');
    q.push('storefront template in:name,description,topics archived:false');
    q.push('shop template in:name,description archived:false');
    if (brief.business_type === 'electronics') q.push('electronics store template in:name,description archived:false');
    q.push('nextjs ecommerce starter in:name,description archived:false');
  } else {
    q.push('website template in:name,description archived:false');
    q.push(`${brief.business_type} website template in:name,description archived:false`);
  }
  return [...new Set(q)].slice(0, 5);
}

function detectStack(repo, paths) {
  const p = paths.join('\n');
  const lang = repo.language || '';
  const bits = [];
  if (/next\.config|app\/page\.|next\.js/i.test(p) || (repo.topics || []).includes('nextjs')) bits.push('Next.js');
  else if (/vite\.config/i.test(p)) bits.push('Vite');
  else if (/nuxt\.config/i.test(p)) bits.push('Nuxt');
  if (/tailwind\.config|@tailwindcss/i.test(p)) bits.push('Tailwind CSS');
  if (/bootstrap/i.test(p) || (repo.topics || []).includes('bootstrap')) bits.push('Bootstrap');
  if (/composer\.json/i.test(p)) bits.push('PHP');
  if (/package\.json/i.test(p) && !bits.includes('Next.js')) bits.push('Node.js');
  if (/\.html?$/im.test(p) && !bits.length) bits.push('Static HTML/CSS');
  if (lang && !bits.some((b) => b.toLowerCase().includes(lang.toLowerCase()))) bits.unshift(lang);
  return [...new Set(bits)].slice(0, 4).join(' + ') || lang || 'Unknown';
}

function extractDemoFromReadme(readme) {
  if (!readme) return '';
  const urls = [...readme.matchAll(/https?:\/\/[^\s)\]"'<>]+/g)].map((m) => m[0].replace(/[.,;:]+$/, ''));
  const preferred = urls.find((u) => /(demo|preview|vercel\.app|netlify\.app|pages\.dev|github\.io|surge\.sh)/i.test(u) && !/img|shields\.io|badge|npmjs|github\.com\/[^/]+\/[^/]+\/(issues|blob)/i.test(u));
  return preferred || '';
}

async function verifyDemo(url) {
  if (!url) return { url: '', ok: false, reason: 'no demo URL' };
  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    if (/^(x|twitter|facebook|instagram|youtube|linkedin|discord|t\.me|medium|dev\.to)\./i.test(host)) {
      return { url, ok: false, reason: 'ссылка ведёт на соцсеть, а не на демоверсию' };
    }
  } catch { return { url, ok: false, reason: 'некорректный URL' }; }
  try {
    const res = await fetchText(url, { timeout: 15000 });
    const ok = res.ok && /text\/html/i.test(res.headers.get('content-type') || 'text/html') && res.text.length > 400;
    return { url: res.url || url, ok, reason: ok ? '' : `HTTP ${res.status} or non-HTML response` };
  } catch (err) {
    return { url, ok: false, reason: err.message };
  }
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const i = idx;
      idx += 1;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

export const githubAdapter = {
  id: 'github',
  label: 'GitHub — открытый исходный код',
  description: 'Поиск реальных репозиториев с открытой лицензией через GitHub API (токен gh используется только в памяти).',
  async search(brief, ctx = {}) {
    const log = ctx.log || (() => {});
    const token = await githubToken();
    const headers = token ? { authorization: `Bearer ${token}` } : {};
    const repoList = Array.isArray(ctx.repoList) ? ctx.repoList.filter(Boolean) : null;
    const queries = repoList ? [] : repoQueries(brief);
    const found = new Map();
    const errors = [];

    if (repoList) {
      log('github', `Проверенный список free-starters: ${repoList.length} репозиториев`);
      for (const fullName of repoList) {
        try {
          const { data } = await fetchJson(`https://api.github.com/repos/${fullName}`, { headers, timeout: 20000 });
          if (data?.full_name) found.set(data.full_name, data);
        } catch (err) {
          errors.push(`GitHub ${fullName}: ${err.message}`);
          log('github', `Не удалось получить ${fullName}: ${err.message}`);
        }
      }
    }

    for (const q of queries) {
      const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=10`;
      try {
        log('github', `Запрос GitHub: ${q}`);
        const { data } = await fetchJson(url, { headers, timeout: 25000 });
        for (const repo of data.items || []) {
          if (!repo.license?.spdx_id || repo.license.spdx_id === 'NOASSERTION') continue;
          if (repo.fork || repo.archived) continue;
          if (repo.size > 180000) continue;
          found.set(repo.full_name, repo);
        }
        await new Promise((r) => setTimeout(r, 700));
      } catch (err) {
        errors.push(`GitHub "${q}": ${err.message}`);
        log('github', `Ошибка запроса «${q}»: ${err.message}`);
      }
    }

    const repos = [...found.values()].slice(0, 24);
    log('github', `Уникальных репозиториев с лицензией: ${repos.length}. Проверяю исходники, страницы и демо.`);

    const enriched = await mapLimit(repos, 5, async (repo) => {
      const base = {
        source: 'github',
        source_key: repo.full_name,
        name: repo.name.replace(/[-_]/g, ' '),
        description: repo.description || '',
        repo_url: repo.html_url,
        demo_url: repo.homepage || '',
        download_url: `https://github.com/${repo.full_name}/archive/refs/heads/${repo.default_branch}.zip`,
        license: repo.license.spdx_id,
        license_url: `${repo.html_url}/blob/${repo.default_branch}/LICENSE`,
        license_class: classifyLicense(repo.license.spdx_id),
        stack: '',
        pages: [],
        missing: [],
        detected: [],
        stars: repo.stargazers_count || 0,
        tags: repo.topics || [],
        pinned_commit: '',
        raw: { html_url: repo.html_url, description: repo.description, topics: repo.topics, default_branch: repo.default_branch, verified_at: new Date().toISOString() },
      };
      try {
        const commit = await fetchJson(`https://api.github.com/repos/${repo.full_name}/commits/${repo.default_branch}`, { headers });
        const sha = commit.data.sha;
        base.pinned_commit = sha;
        base.raw.pinned_commit_source = `commits/${repo.default_branch}`;
        const tree = await fetchJson(`https://api.github.com/repos/${repo.full_name}/git/trees/${sha}?recursive=1`, { headers });
        const paths = (tree.data.tree || []).filter((n) => n.type === 'blob').map((n) => n.path);
        base.raw.file_count = paths.length;
        base.pages = PAGE_PATTERNS.filter(([, re]) => paths.some((p) => re.test(p))).map(([p]) => p);
        base.detected = FEATURE_PATTERNS.filter(([, re]) => paths.some((p) => re.test(p))).map(([f]) => f);
        base.stack = detectStack(repo, paths);
        base.raw.page_evidence = paths.filter((p) => /(^|\/)(index\.html?|shop|store|products?|cart|checkout|about|contact)(\/|\.)/i.test(p)).slice(0, 12);

        const junk = /\b(ios|android|flutter|react[- ]native|telegram|chatbot|scraper|crawler|backend api|rest api|tutorial|course|awesome[- ]list|clone script|dapp|nft marketplace|dictatorship|politics)\b/i;
        const templateish = /template|theme|starter|storefront|boilerplate/i;
        if (!base.pages.includes('home')) return null;
        if (junk.test(`${repo.name} ${repo.description || ''}`) && !templateish.test(`${repo.name} ${repo.description || ''}`)) return null;
        if (brief.wants_ecommerce && !base.pages.some((p) => ['catalogue', 'product', 'cart'].includes(p))) return null;
        if (base.pages.length < 2) return null;

        let readme = '';
        try {
          const r = await fetchText(`https://raw.githubusercontent.com/${repo.full_name}/${sha}/README.md`, { timeout: 12000 });
          if (r.ok) readme = r.text.slice(0, 20000);
        } catch { /* readme optional */ }
        const override = ctx.demoOverrides && Object.prototype.hasOwnProperty.call(ctx.demoOverrides, repo.full_name)
          ? ctx.demoOverrides[repo.full_name]
          : undefined;
        const demoCandidate = override !== undefined ? override : (repo.homepage || extractDemoFromReadme(readme));
        const verified = await verifyDemo(demoCandidate);
        if (verified.ok) {
          base.demo_url = normalizeUrl(verified.url);
          base.raw.demo_verified = true;
        } else {
          base.demo_url = '';
          base.raw.demo_verified = false;
          base.raw.demo_note = `Публичная демоверсия не подтверждена: ${verified.reason}`;
        }
        if ((repo.stargazers_count || 0) < 5 && !base.demo_url && !ctx.allowLowStars) return null;
      } catch (err) {
        base.raw.enrich_error = err.message;
      }
      const briefFeatures = (brief.features || []).map((f) => f.key);
      const pageMap = { catalogue: 'catalogue', search: 'search', filters: 'filters', cart: 'cart', checkout: 'checkout', i18n: 'i18n', admin: 'admin', reviews: 'reviews', auth: 'auth', blog: 'blog', product_page: 'product', product_cards: 'catalogue', contact: 'contact', about: 'about' };
      base.missing = briefFeatures.filter((f) => pageMap[f] && !base.detected.includes(pageMap[f])).map((f) => {
        const label = (brief.features.find((x) => x.key === f) || {}).label || f;
        return `${label}: не обнаружено в исходниках — реализовать самостоятельно`;
      });
      base.license_note = base.license_class === 'strong-copyleft'
        ? 'Strong copyleft: коммерческое использование возможно, но требует выполнения условий распространения исходников. Нужна отдельная проверка.'
        : base.license_class === 'weak-copyleft'
          ? 'Weak copyleft: проверить условия для изменённых файлов и сохранить уведомления.'
          : base.license_class === 'permissive'
            ? 'Разрешительная лицензия: сохранить copyright/LICENSE, проверить права на фото, шрифты и иконки.'
            : 'Лицензия требует ручной проверки.';
      base.score = scoreCandidate(base, brief);
      base.status = 'CODE_LICENSE_VERIFIED';
      return base;
    });

    return { candidates: enriched.filter(Boolean), errors, meta: { queries, repos: repos.length } };
  },
};
