import * as cheerio from 'cheerio';
import { fetchText, stripTags } from './util.js';

const FRAMEWORK_RE = /\b(next(?:\.js)?|react|vite|vue|nuxt|svelte|angular|remix|astro|node(?:\.js)?)\b/i;
const SERVER_RE = /\b(php|laravel|wordpress)\b/i;
const STATIC_RE = /\b(static|html5?|bootstrap|vanilla|css)\b/i;
const SOCIAL_RE = /(^|\.)(x|twitter|facebook|instagram|youtube|linkedin|discord|t\.me|medium|dev\.to)\./i;
const PARKED_RE = /(domain (?:is )?(?:for sale|managed|parked)|buy this domain|this domain is managed|parking page|coming soon|site not found|404 not found)/i;
const WRAPPER_RE = /preview|template preview|live preview|theme preview/i;

export function isFrameworkStack(stack = '') {
  return FRAMEWORK_RE.test(String(stack));
}

export function isServerStack(stack = '') {
  return SERVER_RE.test(String(stack));
}

export function isStaticStack(stack = '') {
  const s = String(stack || '');
  return STATIC_RE.test(s) && !FRAMEWORK_RE.test(s) && !SERVER_RE.test(s);
}

export function isLocalPreviewUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
  } catch {
    return false;
  }
}

/**
 * Check that a URL is a live, viewable site rather than a repository,
 * a parked domain, or a preview wrapper around another site.
 */
export async function checkPreviewUrl(value, { timeout = 12000 } = {}) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, reason: 'Некорректный адрес демо' };
  }
  if (!/^https?:$/.test(url.protocol)) return { ok: false, reason: 'Демо должно открываться по http(s)' };
  if (/(^|\.)github\.com$|(^|\.)raw\.githubusercontent\.com$/i.test(url.hostname) || /^github\.com$/i.test(url.hostname)) {
    return { ok: false, reason: 'Ссылка ведёт на GitHub, а не на работающий сайт' };
  }
  if (SOCIAL_RE.test(url.hostname)) return { ok: false, reason: 'Ссылка ведёт на соцсеть, а не на демоверсию' };

  try {
    const res = await fetchText(url.toString(), { timeout });
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` };
    const type = res.headers.get('content-type') || '';
    if (!/text\/html/i.test(type)) return { ok: false, reason: 'Ответ не является HTML-сайтом' };
    const $ = cheerio.load(res.text);
    const title = $('title').first().text().trim().slice(0, 160);
    const text = stripTags(res.text).slice(0, 2500);
    const iframe = $('iframe[src]').first().attr('src');
    if (iframe) {
      let resolved = '';
      try { resolved = new URL(iframe, res.url || url.toString()).toString(); } catch { /* invalid iframe */ }
      const looksWrapper = WRAPPER_RE.test(`${title} ${text.slice(0, 500)}`);
      if (looksWrapper) {
        return {
          ok: false,
          reason: 'Ссылка открывает страницу-обёртку предпросмотра, а не сам сайт',
          resolvedUrl: resolved || undefined,
          wrapper: true,
        };
      }
    }
    if (PARKED_RE.test(`${title} ${text}`)) {
      return { ok: false, reason: 'Домен занят парковкой или заглушкой, а не демоверсией' };
    }
    if (text.length < 120) return { ok: false, reason: 'Страница пустая или не содержит работающего сайта' };

    return { ok: true, url: res.url || url.toString(), title };
  } catch (err) {
    return { ok: false, reason: err.name === 'AbortError' ? 'Демо не ответило за отведённое время' : err.message };
  }
}

async function checkLocalPreview(value) {
  if (!isLocalPreviewUrl(value)) return { ok: false, reason: 'Локальная сборка должна быть на http://127.0.0.1:<port> или http://localhost:<port>' };
  try {
    const res = await fetch(value, { redirect: 'follow', signal: AbortSignal.timeout(6000) });
    if (!res.ok) return { ok: false, reason: `Локальная сборка ответила HTTP ${res.status}` };
    return { ok: true, url: value };
  } catch (err) {
    return { ok: false, reason: `Локальная сборка недоступна: ${err.message}` };
  }
}

export function describeCandidatePreview(candidate) {
  const shots = candidate.screenshots || [];
  const has = (page, width) => shots.some((s) => s.page === page && Number(s.width) === Number(width) && s.status === 'captured' && s.path);
  const ready = has('home', 1440) && has('home', 390);
  const capturedPages = [...new Set(shots.filter((s) => s.status === 'captured' && s.path).map((s) => s.page))];
  const raw = candidate.raw || {};
  const local = String(raw.local_preview_url || '').trim();
  const demoVerified = raw.demo_verified === true && Boolean(candidate.demo_url);
  let kind = 'source_only';
  let label = 'Только исходники';
  let reason = 'Нет подтверждённого демо и безопасного способа локального просмотра.';

  if (ready) {
    kind = 'ready';
    label = 'Готов к просмотру';
    reason = 'Есть реальные снимки главной страницы на 1440 и 390 px.';
  } else if (local) {
    kind = 'local_pending';
    label = 'Локальная сборка';
    reason = 'Адрес локальной сборки сохранён, но нужен полный комплект снимков главной.';
  } else if (demoVerified) {
    kind = 'demo_pending';
    label = 'Демо проверено';
    reason = 'Демо отвечает, но главная страница ещё не снята в обоих размерах.';
  } else if (candidate.demo_url && raw.demo_checked_at) {
    kind = 'demo_unavailable';
    label = 'Демо недоступно';
    reason = raw.demo_note || 'Проверка демо не подтвердила работающий сайт.';
  } else if (candidate.demo_url) {
    kind = 'demo_unverified';
    label = 'Демо не проверено';
    reason = raw.demo_note || 'Ссылка на демо ещё не проверена.';
  } else if (isServerStack(candidate.stack)) {
    kind = 'needs_local_build';
    label = 'Нужна локальная сборка';
    reason = 'Публичного демо нет; это серверный шаблон (PHP/WordPress), нужен локальный сервер и запуск.';
  } else if (isFrameworkStack(candidate.stack)) {
    kind = 'needs_local_build';
    label = 'Нужна локальная сборка';
    reason = 'Публичного демо нет; это фреймворк — нужен локальный запуск исходников.';
  } else if (isStaticStack(candidate.stack) && candidate.download_url) {
    kind = 'needs_static';
    label = 'Нужна локальная сборка';
    reason = 'Публичного демо нет; статический шаблон можно запустить локально из архива.';
  }

  const siteUrl = demoVerified
    ? candidate.demo_url
    : (ready && local ? local : '');
  return {
    ready,
    kind,
    label,
    reason,
    site_url: siteUrl,
    site_label: local ? 'Открыть локальную сборку' : 'Открыть сайт',
    source_url: candidate.repo_url || '',
    template_url: raw.detail_url || candidate.license_url || '',
    captured_pages: capturedPages,
    captured_count: capturedPages.length,
    captured_shots: shots.filter((s) => s.status === 'captured' && s.path).length,
    declared_pages: candidate.pages || [],
    local_preview_url: local,
  };
}

export async function resolveCandidatePreview(candidate, { log = () => {} } = {}) {
  const raw = candidate.raw || {};
  const local = String(raw.local_preview_url || '').trim();
  if (local) {
    const checked = await checkLocalPreview(local);
    if (checked.ok) return { ok: true, kind: 'local', url: local, source: 'local_preview' };
    log(`Локальная сборка не отвечает: ${checked.reason}`);
  }

  if (candidate.demo_url) {
    log(`Проверяю демо: ${candidate.demo_url}`);
    let checked = await checkPreviewUrl(candidate.demo_url);
    if (!checked.ok && checked.resolvedUrl) {
      log(`Демо — обёртка; проверяю вложенный сайт: ${checked.resolvedUrl}`);
      checked = await checkPreviewUrl(checked.resolvedUrl);
      if (checked.ok) checked.wrapperResolved = true;
    }
    if (checked.ok) return { ok: true, kind: 'demo', url: checked.url, title: checked.title || '', source: 'public_demo', wrapperResolved: Boolean(checked.wrapperResolved) };
    log(`Демо не принято: ${checked.reason}`);
    if (isStaticStack(candidate.stack) && candidate.download_url) {
      return { ok: false, staticFallback: true, reason: `${checked.reason}. Можно проверить статический шаблон локально.` };
    }
    return { ok: false, reason: checked.reason };
  }

  if (isStaticStack(candidate.stack) && candidate.download_url) {
    return { ok: false, staticFallback: true, reason: 'Публичного демо нет; статический шаблон можно проверить локально.' };
  }
  if (isServerStack(candidate.stack)) {
    return { ok: false, reason: 'Публичного демо нет. Это серверный шаблон (PHP/WordPress): требуется локальный сервер; автоматически такой код не запускается.' };
  }
  if (isFrameworkStack(candidate.stack)) {
    return { ok: false, reason: 'Публичного демо нет. Это фреймворк: требуется локальная сборка и запуск (npm install / npm run dev); автоматически такой код не запускается.' };
  }
  return { ok: false, reason: 'Нет проверенного демо и безопасного способа локального запуска.' };
}
