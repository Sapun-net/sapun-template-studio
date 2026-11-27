import * as cheerio from 'cheerio';
import { fetchText, normalizeUrl } from '../../util.js';
import { scoreCandidate } from '../../brief.js';

const BASE = 'https://html5up.net';

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let idx = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const i = idx;
      idx += 1;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

export const html5upAdapter = {
  id: 'html5up',
  label: 'HTML5 UP — бесплатные адаптивные шаблоны',
  description: 'Полные адаптивные HTML5-шаблоны под Creative Commons Attribution 3.0. Подходят для лендингов, портфолио и корпоративных сайтов, но не для e-commerce.',
  async search(brief, ctx = {}) {
    const log = ctx.log || (() => {});
    if (brief.wants_ecommerce) {
      return { candidates: [], errors: [], meta: { skipped: 'HTML5 UP не содержит e-commerce шаблонов с корзиной и каталогом' } };
    }
    const errors = [];
    let entries = [];
    try {
      const res = await fetchText(`${BASE}/`, { timeout: 20000 });
      const $ = cheerio.load(res.text);
      $('article.item').each((_, el) => {
        const slug = $(el).attr('data-name') || '';
        const name = $(el).find('h2').first().text().trim();
        const demo = $(el).find('a[href^="/"]').first().attr('href') || `/${slug}`;
        if (slug && name) entries.push({ slug, name, demo: new URL(demo, BASE).toString() });
      });
    } catch (err) {
      errors.push(`HTML5 UP listing: ${err.message}`);
    }
    log('html5up', `Шаблонов в каталоге: ${entries.length}. Проверяю релевантные.`);
    entries = entries.slice(0, 16);
    const details = await mapLimit(entries, 4, async (entry) => {
      try {
        const res = await fetchText(entry.demo, { timeout: 18000 });
        const $ = cheerio.load(res.text);
        const description = $('meta[name="description"]').attr('content') || $('p').first().text().replace(/\s+/g, ' ').trim() || '';
        const navText = $('nav a').map((_, el) => $(el).text().trim()).get().join(' ');
        const candidate = {
          source: 'html5up',
          source_key: entry.slug,
          name: entry.name,
          description,
          repo_url: '',
          demo_url: normalizeUrl(res.url || entry.demo),
          download_url: `${BASE}/${entry.slug}/download`,
          license: 'CC BY 3.0',
          license_url: `${BASE}/license`,
          license_class: 'permissive',
          license_note: 'Creative Commons Attribution 3.0: коммерческое использование разрешено при указании авторства. Проверить права на демо-изображения и шрифты.',
          stack: 'Static HTML5 + CSS3',
          pages: ['home', ...(/contact|about|portfolio|blog/i.test(navText) ? ['contact'] : [])],
          detected: ['home'],
          missing: [],
          stars: 0,
          tags: ['html5', 'responsive', 'landing'],
          pinned_commit: '',
          version_pin: 'pending:sha256-of-download',
          raw: { detail_url: entry.demo, nav_text: navText.slice(0, 300), verified_at: new Date().toISOString(), demo_verified: true, demo_note: '' },
        };
        const briefFeatures = (brief.features || []).map((f) => f.key);
        const featurePages = { catalogue: 'catalogue', product_page: 'product', product_cards: 'catalogue', contact: 'contact', about: 'about' };
        candidate.missing = briefFeatures.filter((f) => {
          const page = featurePages[f];
          return !(page && candidate.detected.includes(page));
        }).map((f) => {
          const label = (brief.features.find((x) => x.key === f) || {}).label || f;
          return `${label}: отсутствует в статическом шаблоне — реализовать самостоятельно`;
        });
        candidate.score = scoreCandidate(candidate, brief);
        candidate.status = 'CODE_LICENSE_VERIFIED';
        return candidate;
      } catch (err) {
        errors.push(`HTML5 UP ${entry.slug}: ${err.message}`);
        return null;
      }
    });
    return { candidates: details.filter(Boolean), errors, meta: { entries: entries.length } };
  },
};
