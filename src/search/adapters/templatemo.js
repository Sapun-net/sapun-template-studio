import * as cheerio from 'cheerio';
import { fetchText, normalizeUrl, stripTags } from '../../util.js';
import { scoreCandidate } from '../../brief.js';
import { checkPreviewUrl } from '../../preview.js';

const BASE = 'https://templatemo.com';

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

function findTemplateLinks($) {
  const links = new Set();
  $('a[href^="/tm-"]').each((_, el) => {
    const href = $(el).attr('href');
    if (/^\/tm-\d+-[a-z0-9-]+$/.test(href)) links.add(href);
  });
  return [...links];
}

function parseDetail(html, url) {
  const $ = cheerio.load(html);
  const title = $('h1').first().text().trim() || $('title').text().trim();
  const name = title.replace(/^\d+\s+/, '').replace(/\s+Template$/i, '').trim();
  const tags = [...new Set($('a[href^="/tag/"]').map((_, el) => $(el).text().trim()).get())];
  const liveHref = $('a#tm-view').attr('href') || $('a[href^="/live/"]').first().attr('href') || '';
  const downloadHref = $('a#tm-download').attr('href') || $('a[href^="/download/"]').first().attr('href') || '';
  let liveUrl = '';
  if (liveHref) {
    const raw = new URL(liveHref, BASE);
    liveUrl = raw.pathname.startsWith('/live/')
      ? new URL(`/templates/${raw.pathname.split('/').filter(Boolean).pop()}/`, BASE).toString()
      : raw.toString();
  }
  const paragraphs = $('p').map((_, el) => $(el).text().replace(/\s+/g, ' ').trim()).get();
  const licenseParagraph = paragraphs.find((p) => /free to download/i.test(p) && /commercial/i.test(p)) || '';
  const description = paragraphs.find((p) => p.length > 80 && !/free to download/i.test(p) && !/Added:/i.test(p)) || '';
  const bodyText = stripTags(html);
  const pageWords = [];
  if (/product listing|product grid|catalog|shop page/i.test(bodyText)) pageWords.push('catalogue');
  if (/product detail|product page|single product/i.test(bodyText)) pageWords.push('product');
  if (/\bcart\b|shopping cart/i.test(bodyText)) pageWords.push('cart');
  if (/contact/i.test(bodyText)) pageWords.push('contact');
  if (/about/i.test(bodyText)) pageWords.push('about');
  const pageCountMatch = bodyText.match(/(\d+)\s+(standard|html|demo)?\s*pages?/i);
  const image = $('meta[property="og:image"]').attr('content') || $('.tm_screenshot img, .screenshot img').first().attr('src') || '';
  return {
    name: name || url.split('/').pop(),
    description,
    tags,
    licenseParagraph,
    live_url: liveUrl,
    download_url: downloadHref ? new URL(downloadHref, BASE).toString() : '',
    pages: [...new Set(['home', ...pageWords])],
    page_count_note: pageCountMatch ? pageCountMatch[0] : '',
    image: image ? new URL(image, BASE).toString() : '',
  };
}

export const templatemoAdapter = {
  id: 'templatemo',
  label: 'TemplateMo — бесплатные HTML/CSS шаблоны',
  description: 'Каталог полноценных бесплатных HTML/CSS-шаблонов с живыми демо и разрешённым коммерческим использованием.',
  async search(brief, ctx = {}) {
    const log = ctx.log || (() => {});
    const tags = (brief.templatemo_tags?.length ? brief.templatemo_tags : ['business']).slice(0, 4);
    const errors = [];
    const detailLinks = new Set();

    for (const tag of tags) {
      const url = `${BASE}/tag/${encodeURIComponent(tag)}`;
      try {
        log('templatemo', `Категория TemplateMo: ${tag}`);
        const res = await fetchText(url, { timeout: 20000 });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const $ = cheerio.load(res.text);
        for (const href of findTemplateLinks($)) detailLinks.add(href);
      } catch (err) {
        errors.push(`TemplateMo тег ${tag}: ${err.message}`);
      }
      await new Promise((r) => setTimeout(r, 400));
    }

    const links = [...detailLinks].slice(0, 14);
    log('templatemo', `Найдено шаблонов в категориях: ${links.length}. Проверяю лицензию и демо.`);

    const details = await mapLimit(links, 4, async (href) => {
      const url = new URL(href, BASE).toString();
      try {
        const res = await fetchText(url, { timeout: 20000 });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const d = parseDetail(res.text, url);
        const verifiedLicense = /free to download/i.test(d.licenseParagraph) && /commercial/i.test(d.licenseParagraph);
        const demoUrl = d.live_url ? normalizeUrl(d.live_url) : '';
        const demoChecked = demoUrl ? await checkPreviewUrl(demoUrl, { timeout: 10000 }) : { ok: false, reason: 'Живая демоверсия не указана' };
        const candidate = {
          source: 'templatemo',
          source_key: href.replace(/^\//, ''),
          name: d.name,
          description: d.description || `${d.name} — бесплатный HTML/CSS шаблон TemplateMo.`,
          repo_url: '',
          demo_url: demoUrl,
          download_url: d.download_url,
          license: verifiedLicense ? 'TemplateMo Free License (коммерческое использование разрешено)' : 'TemplateMo — требует проверки',
          license_url: url,
          license_class: verifiedLicense ? 'permissive' : 'unknown',
          license_note: verifiedLicense
            ? 'На странице шаблона явно разрешено скачивание, изменение и коммерческое использование. Сохранить уведомление об авторстве.'
            : 'Страница не содержит явного разрешения на коммерческое использование — требуется ручная проверка.',
          stack: /bootstrap/i.test(d.description + d.tags.join(' ')) ? 'Static HTML + Bootstrap' : 'Static HTML/CSS',
          pages: d.pages,
          detected: d.pages,
          missing: [],
          stars: 0,
          tags: d.tags,
          pinned_commit: '',
          version_pin: 'pending:sha256-of-download',
          image: d.image,
          raw: { detail_url: url, license_paragraph: d.licenseParagraph, page_count_note: d.page_count_note, verified_at: new Date().toISOString(), demo_verified: Boolean(demoChecked.ok), demo_note: demoChecked.ok ? '' : demoChecked.reason || '' },
        };
        const briefFeatures = (brief.features || []).map((f) => f.key);
        const featurePages = { catalogue: 'catalogue', product_page: 'product', product_cards: 'catalogue', contact: 'contact', about: 'about' };
        candidate.missing = briefFeatures.filter((f) => {
          const page = featurePages[f];
          return !(page && candidate.detected.includes(page));
        }).map((f) => {
          const label = (brief.features.find((x) => x.key === f) || {}).label || f;
          return `${label}: не заявлено в бесплатной версии — реализовать самостоятельно`;
        });
        candidate.score = scoreCandidate(candidate, brief);
        candidate.status = verifiedLicense ? 'CODE_LICENSE_VERIFIED' : (candidate.demo_url ? 'DISCOVERED' : 'BLOCKED');
        return candidate;
      } catch (err) {
        errors.push(`TemplateMo ${href}: ${err.message}`);
        return null;
      }
    });

    return { candidates: details.filter(Boolean), errors, meta: { tags, links: links.length } };
  },
};
