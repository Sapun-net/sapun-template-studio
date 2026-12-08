import { createEngine } from './engine.js';

const S = {
  projects: [],
  project: null,
  view: 'templates',
  compare: [],
  job: null,
  comparePage: {},
  compareView: { page: 'home', width: 1440 },
  viewer: null,
  detail: null,
  busy: false,
  filters: { license: 'all', demo: 'all', source: 'all' },
  agent: { runners: [], models: [], runs: [], tasks: [], repo: null, selectedTaskId: '', drafts: {} },
  agentJob: null,
  memory: null,
  tasks: [],
  releases: [],
};

const STATUS_LABEL = {
  DISCOVERED: 'Найден',
  CODE_LICENSE_VERIFIED: 'Код и лицензия проверены',
  VISUAL_VERIFIED: 'Снимки получены',
  OWNER_APPROVED: 'Утверждён владельцем',
  IMPLEMENTED: 'Реализован',
  RELEASED: 'Выпущен',
  REJECTED: 'Отклонён',
  BLOCKED: 'Заблокирован',
};

const PAGE_LABEL = {
  home: 'Главная', catalogue: 'Каталог', product: 'Товар', cart: 'Корзина', menu: 'Меню',
  checkout: 'Оформление', about: 'О компании', contact: 'Контакты', blog: 'Блог',
  admin: 'Админка', auth: 'Вход', wishlist: 'Избранное', search: 'Поиск',
};

const $ = (sel) => document.querySelector(sel);

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtDate(iso) {
  if (!iso) return '—';
  try { return new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); }
  catch { return iso; }
}

function shortDate(iso) {
  if (!iso) return '—';
  try { return new Date(iso).toLocaleDateString('ru-RU', { day: '2-digit', month: 'short' }); } catch { return iso; }
}

function toast(message, isError = false) {
  const el = document.createElement('div');
  el.className = `toast${isError ? ' err' : ''}`;
  el.textContent = message;
  $('#toast-root').append(el);
  setTimeout(() => el.remove(), isError ? 6000 : 3500);
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function statusBadge(status) {
  const map = {
    VISUAL_VERIFIED: 'ok', OWNER_APPROVED: 'accent', CODE_LICENSE_VERIFIED: '', DISCOVERED: 'warn',
    BLOCKED: 'err', REJECTED: 'err', IMPLEMENTED: 'ok', RELEASED: 'ok',
  };
  return `<span class="badge ${map[status] ?? ''}">${esc(STATUS_LABEL[status] || status)}</span>`;
}

function licenseBadge(c) {
  if (!c.license) return '<span class="badge err">Лицензия не определена</span>';
  if (c.license_class === 'permissive') return `<span class="badge ok">${esc(c.license)}</span>`;
  if (c.license_class === 'weak-copyleft') return `<span class="badge warn">${esc(c.license)}</span>`;
  if (c.license_class === 'strong-copyleft') return `<span class="badge err">${esc(c.license)} · copyleft</span>`;
  return `<span class="badge warn">${esc(c.license)}</span>`;
}

function mediaUrl(p) {
  return '/media/' + String(p || '').replace(/^media\//, '');
}

function shotFor(c, page, width) {
  return (c.screenshots || []).find((s) => s.page === page && Number(s.width) === Number(width) && s.status === 'captured' && s.path);
}

function pagesOf(c) {
  const captured = (c.screenshots || []).filter((s) => s.status === 'captured').map((s) => s.page);
  return [...new Set([...(c.pages || []), ...captured])].filter((p) => PAGE_LABEL[p] || p === 'home');
}

const SHORTLIST_KEYS = new Set([
  'thefrontkit/nextjs-ecommerce-starter',
  'Blazity/enterprise-commerce',
  'GreatStackDev/gocart',
]);

function isShortlist(c) {
  return SHORTLIST_KEYS.has(c.source_key);
}

function previewOf(c) {
  if (c.preview) return c.preview;
  const has = (page, width) => shotFor(c, page, width);
  const ready = Boolean(has('home', 1440) && has('home', 390));
  const local = String(c.raw?.local_preview_url || '').trim();
  const demo = c.raw?.demo_verified === true && c.demo_url ? c.demo_url : '';
  return {
    ready,
    kind: ready ? 'ready' : local ? 'local_pending' : demo ? 'demo_pending' : c.demo_url ? 'demo_unverified' : 'source_only',
    label: ready ? 'Готов к просмотру' : local ? 'Локальная сборка' : demo ? 'Демо проверено' : c.demo_url ? 'Демо не проверено' : 'Только исходники',
    reason: ready ? 'Есть реальные снимки главной 1440 и 390.' : local ? 'Нужны снимки локальной сборки.' : c.demo_url ? 'Ссылка на демо ещё не проверена.' : 'Нет подтверждённого демо.',
    site_url: demo || (ready && local ? local : ''),
    site_label: local ? 'Открыть локальную сборку' : 'Открыть сайт',
    captured_pages: capturedPages(c),
    captured_count: capturedPages(c).length,
    captured_shots: (c.screenshots || []).filter((s) => s.status === 'captured' && s.path).length,
    declared_pages: c.pages || [],
    local_preview_url: local,
  };
}

function siteUrl(c) {
  return previewOf(c).site_url || '';
}

function sourceUrl(c) {
  return c.repo_url || previewOf(c).template_url || c.download_url || '';
}

function sourceLabel(c) {
  if (c.repo_url) return 'Исходный код ↗';
  if (previewOf(c).template_url) return 'Страница шаблона ↗';
  if (c.download_url) return 'Скачать исходники ↗';
  return '';
}

function readyCandidates(project) {
  return (project.candidates || []).filter((c) => previewOf(c).ready);
}

/* ---------------- Markdown ---------------- */
function inlineMd(text) {
  return text
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
}

function md(src) {
  const lines = String(src || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let inCode = false;
  let list = null;
  let table = null;

  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  const closeTable = () => {
    if (table) {
      const [head, ...rows] = table;
      out.push('<table><thead><tr>' + head.map((c) => `<th>${inlineMd(esc(c))}</th>`).join('') + '</tr></thead><tbody>');
      for (const r of rows) out.push('<tr>' + r.map((c) => `<td>${inlineMd(esc(c))}</td>`).join('') + '</tr>');
      out.push('</tbody></table>');
      table = null;
    }
  };

  for (const raw of lines) {
    if (/^```/.test(raw.trim())) {
      if (inCode) { out.push('</code></pre>'); inCode = false; }
      else { closeList(); closeTable(); out.push('<pre><code>'); inCode = true; }
      continue;
    }
    if (inCode) { out.push(esc(raw)); continue; }
    const line = raw.trimEnd();
    if (!line.trim()) { closeList(); closeTable(); continue; }
    if (/^\|/.test(line)) {
      const cells = line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((s) => s.trim());
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
      if (!table) { closeList(); table = []; }
      table.push(cells);
      continue;
    }
    closeTable();
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) { closeList(); out.push(`<h${h[1].length}>${inlineMd(esc(h[2]))}</h${h[1].length}>`); continue; }
    if (/^>\s?/.test(line)) { closeList(); out.push(`<blockquote>${inlineMd(esc(line.replace(/^>\s?/, '')))}</blockquote>`); continue; }
    if (/^---+\s*$/.test(line)) { closeList(); out.push('<hr>'); continue; }
    const ul = line.match(/^\s*[-*]\s+(.*)$/);
    if (ul) { if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; } out.push(`<li>${inlineMd(esc(ul[1]))}</li>`); continue; }
    const ol = line.match(/^\s*\d+\.\s+(.*)$/);
    if (ol) { if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; } out.push(`<li>${inlineMd(esc(ol[1]))}</li>`); continue; }
    closeList();
    out.push(`<p>${inlineMd(esc(line))}</p>`);
  }
  closeList(); closeTable();
  if (inCode) out.push('</code></pre>');
  return out.join('\n');
}

/* ---------------- Layout ---------------- */
function renderNav() {
  const nav = $('#project-nav');
  if (!S.projects.length) { nav.innerHTML = '<div class="nav-empty">Пока нет проектов.<br>Создайте первый.</div>'; return; }
  nav.innerHTML = S.projects.map((p) => `
    <a class="nav-item ${S.project?.id === p.id ? 'is-active' : ''}" href="#/p/${esc(p.id)}/templates">
      <strong>${esc(p.name)}</strong>
      <span>${esc(p.status || 'draft')} · ${p.candidate_count || 0} шаблонов</span>
    </a>`).join('');
}

function setMain(html) {
  $('#main').innerHTML = html;
  window.scrollTo(0, 0);
}

function emptyState(title, text, action = '') {
  return `<div class="empty-state"><h3>${esc(title)}</h3><p>${esc(text)}</p>${action}</div>`;
}

/* Design Engine: Inspector / Library / Composition for existing sites.
   Измерения и решения живут в src/engine; здесь только отображение. */
const engine = createEngine({ esc, api, toast, setMain, setShell: (p, v, body) => renderShell(p, v, body), fmtDate });

/* ---------------- Projects ---------------- */
function renderProjects() {
  const examples = [
    'Нужен современный сайт магазина бытовой техники в Батуми. Каталог, поиск, фильтры, карточки, корзина, русский, английский и грузинский языки.',
    'Корпоративный сайт строительной компании в Тбилиси: услуги, проекты, о компании, контакты. Русский и английский.',
    'Лендинг для SaaS-продукта: современный, минималистичный, с тарифами и формой заявки.',
  ];
  setMain(`
    <header class="page-head">
      <div>
        <div class="kicker">SAPUN / Free template first</div>
        <h1>Найдите дизайн.<br>Зафиксируйте. Постройте.</h1>
        <p class="lede">Студия ищет реальные бесплатные шаблоны в открытых источниках, снимает их настоящие desktop и mobile экраны, фиксирует выбранную версию и передаёт точный контекст интегратору.</p>
      </div>
      <div class="head-actions">
        <span class="badge">Только free / open source</span>
      </div>
    </header>

    <div class="brief-grid">
      <section class="panel panel-pad">
        <div class="kicker muted">Новый проект</div>
        <h2 style="font-size:26px;margin:6px 0 12px">Опишите задачу обычным языком</h2>
        <form id="new-project-form">
          <div class="form-row">
            <div class="field"><label>Название проекта</label><input class="input" name="name" placeholder="Например, Batumi Home" autocomplete="off"></div>
            <div class="field"><label>Клиент</label><input class="input" name="client" placeholder="Например, KTM Group" autocomplete="off"></div>
          </div>
          <div class="field" style="margin-top:12px">
            <label>Бриф</label>
            <textarea class="textarea" name="brief_text" required placeholder="Тип бизнеса, задачи, страницы, функции, языки, стиль…">${esc(examples[0])}</textarea>
          </div>
          <div class="chip-row" style="margin-top:10px">
            ${examples.map((e, i) => `<button type="button" class="chip" data-example="${i}">${['Магазин техники', 'Строительная компания', 'SaaS-лендинг'][i]}</button>`).join('')}
          </div>
          <div class="form-actions">
            <span class="hint">Анкета не нужна — система разберёт текст сама.</span>
            <button class="btn btn-accent" type="submit">Создать проект →</button>
          </div>
        </form>
      </section>

      <aside class="panel panel-pad">
        <div class="kicker muted">Рабочий процесс</div>
        <h2 style="font-size:23px;margin:6px 0 12px">Четыре роли, один контракт</h2>
        <div class="req-list">
          <div class="req-row" style="grid-template-columns:34px 1fr"><dt>01</dt><dd><strong>Researcher</strong> — ищет только бесплатные полные шаблоны с открытым кодом и проверяет лицензию.</dd></div>
          <div class="req-row" style="grid-template-columns:34px 1fr"><dt>02</dt><dd><strong>Curator</strong> — снимает реальные экраны 1440/390 и готовит сравнение.</dd></div>
          <div class="req-row" style="grid-template-columns:34px 1fr"><dt>03</dt><dd><strong>Owner</strong> — выбирает один дизайн; агент не утверждает за владельца.</dd></div>
          <div class="req-row" style="grid-template-columns:34px 1fr"><dt>04</dt><dd><strong>Integrator</strong> — работает под TEMPLATE-LOCK, без самовольной композиции.</dd></div>
        </div>
      </aside>
    </div>

    <section class="section">
      <div class="section-head">
        <h2>Проекты</h2>
        <p class="hint">Локальная база. Всё сохраняется между запусками.</p>
      </div>
      ${S.projects.length ? `<div class="project-grid">${S.projects.map((p) => `
        <a class="project-card" href="#/p/${esc(p.id)}/templates">
          <div class="chip-row"><span class="badge">${esc(p.status || 'draft')}</span><span class="badge">${p.candidate_count || 0} шаблонов</span></div>
          <h3>${esc(p.name)}</h3>
          <p class="brief-snippet">${esc(p.brief_text || '')}</p>
          <div class="meta-row"><span>${esc(p.brief?.site_type_label || '')}</span><span>${shortDate(p.updated_at)}</span></div>
        </a>`).join('')}</div>` : emptyState('Пока пусто', 'Создайте первый проект — студия предложит реальные шаблоны из внешних источников.')}
    </section>
  `);

  const form = $('#new-project-form');
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const briefText = String(fd.get('brief_text') || '').trim();
    if (briefText.length < 20) { toast('Опишите задачу подробнее — минимум 20 символов', true); return; }
    try {
      const { project } = await api('/api/projects', { method: 'POST', body: { name: fd.get('name'), client: fd.get('client'), brief_text: briefText } });
      S.projects.unshift({ ...project, candidate_count: 0 });
      toast('Проект создан. Разбираю бриф.');
      location.hash = `#/p/${project.id}/brief`;
    } catch (err) { toast(err.message, true); }
  });
  document.querySelectorAll('[data-example]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ta = form.querySelector('textarea[name="brief_text"]');
      ta.value = examples[Number(btn.dataset.example)];
      ta.focus();
    });
  });
}

/* ---------------- Project shell ---------------- */
function renderShell(project, view, body) {
  const tabs = project.kind === 'existing' ? engine.tabsForExisting() : [
    ['brief', 'Бриф'], ['templates', 'Шаблоны'], ['compare', 'Сравнение'], ['lock', 'Template Lock'],
    ['build', 'Проект'], ['tasks', 'Задачи'], ['memory', 'Память'], ['ai', 'AI-разработчик'],
    ['releases', 'Релизы'], ['review', 'Fidelity Review'],
  ];
  setMain(`
    <header class="page-head">
      <div>
        <div class="kicker">${project.kind === 'existing' ? 'Design Engine' : `${esc(project.brief?.site_type_label || 'Проект')} · ${esc(project.brief?.business_type_label || '')}`}</div>
        <h1>${esc(project.name)}</h1>
        <p class="lede">${esc(project.kind === 'existing' ? (project.site_url || 'Существующий сайт подключён для read-only аудита') : (project.brief?.summary || project.brief_text))}</p>
      </div>
      <div class="head-actions">
        ${project.kind === 'existing'
          ? '<span class="badge">Production не изменяется</span>'
          : (project.selection ? `<span class="badge accent">Выбран и утверждён: ${esc(project.selection.candidate?.name || '')}</span>` : '<span class="badge warn">Шаблон не утверждён</span>')}
        <a class="btn btn-ghost btn-sm" href="/api/projects/${esc(project.id)}/export">Экспорт JSON</a>
      </div>
    </header>
    <nav class="chip-row" style="margin-bottom:22px">
      ${tabs.map(([id, label]) => `<a class="chip" style="${view === id ? 'background:var(--ink);color:#fff;border-color:var(--ink)' : ''}" href="#/p/${esc(project.id)}/${id}">${label}${id === 'templates' && project.candidates.length ? ` · ${project.candidates.length}` : ''}${id === 'compare' && S.compare.length ? ` · ${S.compare.length}` : ''}</a>`).join('')}
    </nav>
    ${body}
  `);
}

/* ---------------- Brief ---------------- */
function renderBrief(project) {
  const b = project.brief || {};
  const pages = (b.pages || []).map((p) => `<span class="badge">${esc(PAGE_LABEL[p] || p)}</span>`).join('');
  const features = (b.features || []).map((f) => `<span class="badge">${esc(f.label)}</span>`).join('');
  const langs = (b.languages || []).map((l) => `<span class="badge">${esc(l.label)}</span>`).join('');
  const styles = (b.style || []).map((s) => `<span class="badge">${esc(s.label)}</span>`).join('');
  const body = `
    <div class="brief-grid">
      <section class="panel panel-pad">
        <div class="kicker muted">Исходная задача</div>
        <form id="brief-form">
          <textarea class="textarea" name="brief_text" style="min-height:180px;margin-top:8px">${esc(project.brief_text)}</textarea>
          <div class="form-actions">
            <span class="hint">Изменение текста пересоберёт структурированные требования.</span>
            <button class="btn btn-ghost" type="submit">Пересобрать бриф</button>
            <button class="btn btn-accent" type="button" id="search-btn">Искать бесплатные шаблоны →</button>
          </div>
        </form>
        <div id="job-panel"></div>
        <div class="section" style="margin-top:26px">
          <div class="section-head"><h2 style="font-size:20px">Источники</h2><p class="hint">Адаптеры можно расширять независимо.</p></div>
          <div class="source-grid" id="source-grid">
            <div class="source-card"><strong>GitHub API</strong><span>open source</span><div class="count">—</div></div>
            <div class="source-card"><strong>TemplateMo</strong><span>free HTML</span><div class="count">—</div></div>
            <div class="source-card"><strong>HTML5 UP</strong><span>CC BY 3.0</span><div class="count">—</div></div>
          </div>
          <div id="source-detail" style="margin-top:10px"></div>
        </div>
      </section>

      <aside class="panel panel-pad">
        <div class="kicker muted">Структурированные требования</div>
        <p class="brief-summary" style="margin-top:8px">${esc(b.summary || '—')}</p>
        <dl class="req-list">
          <div class="req-row"><dt>Тип сайта</dt><dd><span class="badge dark">${esc(b.site_type_label || '—')}</span></dd></div>
          <div class="req-row"><dt>Бизнес</dt><dd>${esc(b.business_type_label || '—')}</dd></div>
          <div class="req-row"><dt>Аудитория</dt><dd>${esc(b.audience || '—')}</dd></div>
          <div class="req-row"><dt>Страницы</dt><dd>${pages || '—'}</dd></div>
          <div class="req-row"><dt>Функции</dt><dd>${features || '—'}</dd></div>
          <div class="req-row"><dt>Языки</dt><dd>${langs || '—'}</dd></div>
          <div class="req-row"><dt>Стиль</dt><dd>${styles || '—'}</dd></div>
        </dl>
        <div class="kicker muted" style="margin-top:18px">Ограничения</div>
        <ul class="constraints">${(b.constraints || []).map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
        ${project.runs?.length ? `<div class="kicker muted" style="margin-top:20px">Последний поиск</div><p class="hint" style="margin-top:5px">${fmtDate(project.runs[0].started_at)} · ${esc(project.runs[0].status)}</p>` : ''}
      </aside>
    </div>`;

  renderShell(project, 'brief', body);

  $('#brief-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = e.target.brief_text.value.trim();
    try {
      const { project: updated } = await api(`/api/projects/${project.id}`, { method: 'PATCH', body: { brief_text: text } });
      Object.assign(project, updated);
      toast('Бриф пересобран');
      renderBrief(project);
    } catch (err) { toast(err.message, true); }
  });

  $('#search-btn')?.addEventListener('click', () => startSearch(project));
  renderLastRun(project);
}

function renderLastRun(project) {
  const run = project.runs?.[0];
  if (!run) return;
  const grid = $('#source-grid');
  if (!grid) return;
  const items = Object.values(run.sources || {});
  if (!items.length) return;
  grid.innerHTML = items.map((s) => `
    <div class="source-card ${s.status === 'error' ? 'is-error' : ''} ${s.status === 'skipped' ? 'is-skipped' : ''}">
      <strong>${esc(s.label || s.id)}</strong>
      <span>${esc(s.status)} · ${s.ms ? `${(s.ms / 1000).toFixed(1)} с` : ''}</span>
      <div class="count">${s.count ?? '—'}</div>
    </div>`).join('');
  const errors = items.flatMap((s) => s.errors || []);
  $('#source-detail').innerHTML = errors.length
    ? `<div class="hint" style="color:var(--danger)">${errors.slice(0, 3).map(esc).join('<br>')}</div>`
    : '<div class="hint">Все доступные источники ответили. Недоступный источник не блокирует остальные.</div>';
}

async function startSearch(project) {
  const panel = $('#job-panel');
  if (!panel) return;
  panel.innerHTML = '<div class="job-panel"><div class="job-head"><strong>Ищу шаблоны в интернете…</strong><span class="badge">running</span></div><div class="job-log" id="job-log"></div><div class="progress-bar"><i></i></div></div>';
  try {
    const { jobId } = await api(`/api/projects/${project.id}/search`, { method: 'POST' });
    await pollJob(jobId, {
      onLog: (job) => {
        const log = $('#job-log');
        if (log) log.innerHTML = job.log.slice(-40).map((l) => `<div><span class="t">${new Date(l.at).toLocaleTimeString('ru-RU')}</span>${esc(l.message)}</div>`).join('');
      },
      onDone: async (job) => {
        await refreshProject(project.id);
        const added = job.result?.saved?.added ?? 0;
        toast(`Поиск завершён: ${job.result?.candidates?.length ?? 0} кандидатов, добавлено ${added}`);
        if (location.hash.endsWith('/templates')) renderTemplates(S.project);
        else location.hash = `#/p/${project.id}/templates`;
      },
    });
  } catch (err) { toast(err.message, true); }
}

/* ---------------- Templates ---------------- */
function renderTemplates(project) {
  const allCands = [...(project.candidates || [])].sort((a, b) => {
    const ap = previewOf(a);
    const bp = previewOf(b);
    return (bp.ready ? 1 : 0) - (ap.ready ? 1 : 0)
      || (isShortlist(b) ? 1 : 0) - (isShortlist(a) ? 1 : 0)
      || (b.score || 0) - (a.score || 0);
  });
  const f = S.filters;
  const filtered = allCands.filter((c) => {
    if (f.license !== 'all' && c.license_class !== f.license) return false;
    if (f.demo === 'ready' && !previewOf(c).ready) return false;
    if (f.source !== 'all' && c.source !== f.source) return false;
    return true;
  });
  const readyAll = allCands.filter((c) => previewOf(c).ready);
  const ready = filtered.filter((c) => previewOf(c).ready);
  const rest = filtered.filter((c) => !previewOf(c).ready);
  const readyIds = ready.map((c) => c.id);
  const readySet = new Set(readyAll.map((c) => c.id));
  if (S.compare.some((id) => !readySet.has(id))) {
    S.compare = S.compare.filter((id) => readySet.has(id));
    localStorage.setItem(`studio-compare-${project.id}`, JSON.stringify(S.compare));
  }
  const sources = [...new Set(allCands.map((c) => c.source))];
  const body = `
    ${project.selection ? `<div class="approved-banner">
      <div>
        <div class="kicker">Решение владельца зафиксировано</div>
        <h2>Выбран и утверждён: ${esc(project.selection.candidate?.name || '')}</h2>
        <p>Версия, лицензия и снимки записаны в <code>TEMPLATE-LOCK.md</code>. Следующий этап — подготовить рабочую папку проекта.</p>
      </div>
      <a class="btn btn-accent" href="#/p/${esc(project.id)}/lock">Подготовить проект →</a>
    </div>` : ''}
    <div class="toolbar">
      <div class="chip-row">
        <span class="badge ok">${readyAll.length} можно смотреть</span>
        <span class="badge">${allCands.length - readyAll.length} остальных</span>
        <span class="badge">${allCands.length} найдено</span>
        <span class="badge accent">${allCands.filter((c) => c.status === 'OWNER_APPROVED').length} утверждён</span>
      </div>
      <div class="chip-row">
        <button class="btn btn-ghost btn-sm" id="search-again">Искать заново</button>
        <button class="btn btn-accent btn-sm" id="compare-selected" ${S.compare.length < 2 ? 'disabled' : ''}>Сравнить ${S.compare.length || ''} →</button>
      </div>
    </div>
    <div class="toolbar" style="margin-top:-6px">
      <div class="chip-row">
        <select class="input" id="filter-license" style="width:auto;padding:6px 9px;font-size:12px">
          <option value="all">Все лицензии</option>
          <option value="permissive" ${f.license === 'permissive' ? 'selected' : ''}>Permissive</option>
          <option value="weak-copyleft" ${f.license === 'weak-copyleft' ? 'selected' : ''}>Weak copyleft</option>
          <option value="strong-copyleft" ${f.license === 'strong-copyleft' ? 'selected' : ''}>Strong copyleft</option>
        </select>
        <select class="input" id="filter-demo" style="width:auto;padding:6px 9px;font-size:12px">
          <option value="all">Все варианты</option>
          <option value="ready" ${f.demo === 'ready' ? 'selected' : ''}>Только готовые к просмотру</option>
        </select>
        <select class="input" id="filter-source" style="width:auto;padding:6px 9px;font-size:12px">
          <option value="all">Все каталоги</option>
          ${sources.map((s) => `<option value="${esc(s)}" ${f.source === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
        </select>
      </div>
      <p class="hint">${filtered.length} из ${allCands.length} показано</p>
    </div>
    <div id="job-panel"></div>
    ${!allCands.length ? emptyState('Шаблонов пока нет', 'Запустите поиск: студия обойдёт реальные внешние источники и сохранит результаты.', '<button class="btn btn-accent" id="empty-search">Искать шаблоны</button>') : !filtered.length ? emptyState('Ничего не найдено по фильтрам', 'Сбросьте фильтры или выполните новый поиск.', '<button class="btn btn-ghost" id="reset-filters">Сбросить фильтры</button>') : `
      <section class="gallery-section" id="ready-gallery">
        <div class="gallery-section-head">
          <div><h2>Смотреть дизайны <span class="badge ok">${ready.length}</span></h2><p class="hint">Только реальные снимки главной страницы на desktop 1440 и mobile 390. Нажмите «Смотреть дизайн», чтобы открыть полноэкранный просмотр.</p></div>
          <span class="hint">Финалистов KTM: ${ready.filter(isShortlist).length} · дополнительно: ${ready.length - ready.filter(isShortlist).length}</span>
        </div>
        ${ready.length ? `<div class="gallery" id="gallery">${ready.map((c) => cardHtml(c, { ready: true, viewerIds: readyIds })).join('')}</div>` : emptyState('Нет готовых к просмотру по фильтрам', 'Сбросьте фильтры или подготовьте просмотр для кандидатов из раздела ниже.', '<button class="btn btn-ghost" id="reset-filters-ready">Сбросить фильтры</button>')}
      </section>
      ${rest.length ? `<details class="secondary-gallery" id="secondary-gallery">
        <summary><span>Остальные найденные <span class="badge">${rest.length}</span></span><span class="hint">Технические кандидаты: нужны демо или локальная сборка</span></summary>
        <p class="hint secondary-note">Эти варианты сохранены в проекте, но у них нет готового просмотра главной 1440/390. «Подготовить просмотр» объяснит, что требуется, и не будет выдавать список файлов GitHub за работающие страницы.</p>
        <div class="gallery secondary">${rest.map((c) => cardHtml(c, { ready: false })).join('')}</div>
      </details>` : ''}
    `}
  `;
  renderShell(project, 'templates', body);
  renderLastRun(project);

  $('#filter-license')?.addEventListener('change', (e) => { S.filters.license = e.target.value; renderTemplates(project); });
  $('#filter-demo')?.addEventListener('change', (e) => { S.filters.demo = e.target.value; renderTemplates(project); });
  $('#filter-source')?.addEventListener('change', (e) => { S.filters.source = e.target.value; renderTemplates(project); });
  $('#reset-filters')?.addEventListener('click', () => { S.filters = { license: 'all', demo: 'all', source: 'all' }; renderTemplates(project); });
  $('#reset-filters-ready')?.addEventListener('click', () => { S.filters = { license: 'all', demo: 'all', source: 'all' }; renderTemplates(project); });
  $('#search-again')?.addEventListener('click', () => startSearch(project));
  $('#empty-search')?.addEventListener('click', () => startSearch(project));
  $('#compare-selected')?.addEventListener('click', () => {
    if (S.compare.length < 2) { toast('Выберите минимум два шаблона', true); return; }
    location.hash = `#/p/${project.id}/compare`;
  });

  document.querySelectorAll('[data-compare]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const id = cb.dataset.compare;
      if (cb.checked) {
        if (S.compare.length >= 3) { cb.checked = false; toast('Для сравнения доступно максимум три шаблона', true); return; }
        S.compare.push(id);
      } else {
        S.compare = S.compare.filter((x) => x !== id);
      }
      localStorage.setItem(`studio-compare-${project.id}`, JSON.stringify(S.compare));
      updateCompareButton();
    });
  });

  document.querySelectorAll('[data-detail]').forEach((el) => {
    el.addEventListener('click', () => openDetail(project, el.dataset.detail));
  });
  document.querySelectorAll('[data-prepare]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      openDetail(project, el.dataset.prepare);
    });
  });
  document.querySelectorAll('[data-select]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const candidate = project.candidates.find((x) => x.id === el.dataset.select);
      if (candidate) openSelectionConfirm(project, candidate);
    });
  });
  document.querySelectorAll('[data-viewer-open]').forEach((b) => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const index = Math.max(0, readyIds.indexOf(b.dataset.viewerOpen));
      openViewer(project, readyIds, index, { page: S.compareView.page, width: S.compareView.width });
    });
  });
}

function updateCompareButton() {
  const btn = $('#compare-selected');
  if (!btn) return;
  btn.disabled = S.compare.length < 2;
  btn.textContent = `Сравнить ${S.compare.length || ''} →`;
}

function cardHtml(c, { ready = false } = {}) {
  const p = previewOf(c);
  const shot = shotFor(c, 'home', 1440) || shotFor(c, 'home', 390);
  const selected = S.compare.includes(c.id);
  const approved = S.project?.selection?.candidate_id === c.id;
  const shortlist = isShortlist(c);
  const site = p.site_url;
  const source = sourceUrl(c);
  const media = shot
    ? (ready
      ? `<button class="tcard-media" data-viewer-open="${esc(c.id)}" aria-label="Посмотреть ${esc(c.name)} крупно">
           <img src="${mediaUrl(shot.path)}" alt="${esc(c.name)} — реальный снимок главной" loading="lazy">
           <span class="badge ok">${esc(p.label)}</span>
           <span class="score">${c.score ?? 0}</span>
         </button>`
      : `<div class="tcard-media is-secondary" data-detail="${esc(c.id)}">
           <img src="${mediaUrl(shot.path)}" alt="${esc(c.name)} — неполный снимок" loading="lazy">
           <span class="badge warn">${esc(p.label)}</span>
           <span class="score">${c.score ?? 0}</span>
         </div>`)
    : `<div class="tcard-media is-empty" data-detail="${esc(c.id)}">
         <div class="no-shot"><strong>${esc(p.label)}</strong><span>${esc(p.reason)}</span><span class="badge warn">нет готового просмотра</span></div>
         <span class="score">${c.score ?? 0}</span>
       </div>`;
  return `
    <article class="tcard ${ready ? '' : 'is-secondary'}">
      ${media}
      <div class="tcard-body">
        <div class="tcard-source">${esc(c.source)} · ${esc(c.stack || 'stack?')}</div>
        <h3 data-detail="${esc(c.id)}" style="cursor:pointer">${esc(c.name)}</h3>
        <p class="tcard-desc">${esc(c.description || 'Описание отсутствует')}</p>
        <div class="tcard-meta">
          ${licenseBadge(c)}
          ${shortlist ? '<span class="badge accent">Финалист KTM</span>' : ''}
          ${ready ? `<span class="badge ok">${p.captured_shots} снимков · ${p.captured_count} стр.</span>` : `<span class="badge">Исходники: ${p.declared_pages.length} стр. · не проверено</span>`}
          ${c.stars ? `<span class="badge">★ ${c.stars}</span>` : ''}
        </div>
        ${ready ? '' : `<p class="tcard-state">${esc(p.reason)}</p>`}
        ${ready ? (approved
          ? `<div class="tcard-approved"><span class="badge accent">Выбран и утверждён</span><a class="btn btn-accent btn-sm" href="#/p/${esc(S.project.id)}/lock">Подготовить проект →</a></div>`
          : `<button class="btn btn-select" data-select="${esc(c.id)}">Выбрать этот шаблон</button>`) : ''}
        <div class="tcard-actions">
          ${ready ? `<button class="btn btn-accent btn-sm" data-viewer-open="${esc(c.id)}">Смотреть дизайн</button>` : `<button class="btn btn-accent btn-sm" data-prepare="${esc(c.id)}">Подготовить просмотр</button>`}
          ${site ? `<a class="btn btn-ghost btn-sm" href="${esc(site)}" target="_blank" rel="noreferrer">${esc(p.site_label)} ↗</a>` : ''}
          ${source ? `<a class="btn btn-ghost btn-sm" href="${esc(source)}" target="_blank" rel="noreferrer">${esc(sourceLabel(c))}</a>` : ''}
        </div>
        <div class="tcard-foot">
          ${ready ? `<label class="tcard-check"><input type="checkbox" data-compare="${esc(c.id)}" ${selected ? 'checked' : ''}> в сравнение</label>` : `<span class="hint">${esc(p.label)}</span>`}
          <button class="btn btn-sm btn-ghost" data-detail="${esc(c.id)}">Подробнее</button>
        </div>
      </div>
    </article>`;
}

async function captureAll(project, ids) {
  if (!ids.length) { toast('У всех шаблонов уже есть снимки'); return; }
  const panel = $('#job-panel');
  if (panel) panel.innerHTML = '<div class="job-panel"><div class="job-head"><strong>Снимаю реальные экраны…</strong><span class="badge">running</span></div><div class="job-log" id="job-log"></div><div class="progress-bar"><i></i></div></div>';
  try {
    const { jobId } = await api(`/api/projects/${project.id}/screenshots`, { method: 'POST', body: { candidateIds: ids } });
    await pollJob(jobId, {
      onLog: (job) => {
        const log = $('#job-log');
        if (log) log.innerHTML = job.log.slice(-40).map((l) => `<div><span class="t">${new Date(l.at).toLocaleTimeString('ru-RU')}</span>${esc(l.message)}</div>`).join('');
      },
      onDone: async () => {
        await refreshProject(project.id);
        toast('Снимки готовы');
        renderTemplates(S.project);
      },
    });
  } catch (err) { toast(err.message, true); }
}

async function preparePreview(project, candidate) {
  const panel = document.querySelector('#modal-job-panel') || $('#job-panel');
  if (panel) panel.innerHTML = '<div class="job-panel"><div class="job-head"><strong>Проверяю безопасный просмотр…</strong><span class="badge">running</span></div><div class="job-log" id="job-log"></div><div class="progress-bar"><i></i></div></div>';
  const modalOpen = Boolean($('#modal-root')?.innerHTML);
  try {
    const { jobId } = await api(`/api/projects/${project.id}/candidates/${candidate.id}/prepare`, { method: 'POST' });
    await pollJob(jobId, {
      onLog: (job) => {
        const log = document.querySelector('#modal-job-panel #job-log') || document.querySelector('#job-panel #job-log');
        if (log) log.innerHTML = job.log.slice(-40).map((l) => `<div><span class="t">${new Date(l.at).toLocaleTimeString('ru-RU')}</span>${esc(l.message)}</div>`).join('');
      },
      onDone: async (job) => {
        await refreshProject(project.id);
        toast('Просмотр подготовлен');
        if (modalOpen) openDetail(S.project, candidate.id);
        else renderTemplates(S.project);
        return job;
      },
    });
  } catch (err) {
    toast(err.message, true);
    await refreshProject(project.id).catch(() => {});
    if (modalOpen) openDetail(S.project, candidate.id);
    else renderTemplates(S.project);
  }
}

/* ---------------- Detail modal ---------------- */
function openDetail(project, candidateId) {
  const c = project.candidates.find((x) => x.id === candidateId);
  if (!c) return;
  const p = previewOf(c);
  const pages = p.captured_pages.length ? p.captured_pages : ['home'];
  S.detail = { id: c.id, page: 'home', width: 1440 };
  const onSite = p.site_url ? `<a class="btn btn-ghost btn-sm" href="${esc(p.site_url)}" target="_blank" rel="noreferrer">${esc(p.site_label)} ↗</a>` : '';
  const source = sourceUrl(c);
  const sourceLink = source ? `<a class="btn btn-ghost btn-sm" href="${esc(source)}" target="_blank" rel="noreferrer">${esc(sourceLabel(c))}</a>` : '';
  const body = `
    <div class="preview-state ${p.ready ? 'is-ready' : 'is-pending'}">
      <div><strong>${esc(p.label)}</strong><span>${esc(p.reason)}</span></div>
      <span class="badge ${p.ready ? 'ok' : 'warn'}">${p.ready ? 'главная 1440 + 390' : 'нужен просмотр'}</span>
    </div>
    <div class="detail-top">
      <div>
        <div class="shot-tabs" id="detail-tabs">
          ${pages.map((page) => `<button class="chip" data-page="${esc(page)}" style="${page === 'home' ? 'background:var(--ink);color:#fff;border-color:var(--ink)' : ''}">${esc(PAGE_LABEL[page] || page)}</button>`).join('')}
          <span style="flex:1"></span>
          <button class="chip" data-width="1440" style="background:var(--ink);color:#fff;border-color:var(--ink)">Desktop 1440</button>
          <button class="chip" data-width="390">Mobile 390</button>
        </div>
        <div id="detail-shot"></div>
      </div>
      <aside>
        <table class="meta-table">
          <tr><th>Источник</th><td>${esc(c.source)}</td></tr>
          <tr><th>Лицензия</th><td>${licenseBadge(c)}<div class="hint" style="margin-top:5px">${esc(c.license_note || '')}</div></td></tr>
          <tr><th>Стек</th><td>${esc(c.stack || '—')}</td></tr>
          <tr><th>Заявлено в исходниках</th><td>${(c.pages || []).map((page) => `<span class="badge">${esc(PAGE_LABEL[page] || page)}</span>`).join(' ') || '—'} <div class="hint" style="margin-top:5px">Это список файлов/страниц, а не подтверждение работы.</div></td></tr>
          <tr><th>Реальные экраны</th><td>${p.captured_pages.length ? p.captured_pages.map((page) => `<span class="badge ok">${esc(PAGE_LABEL[page] || page)}</span>`).join(' ') : '<span class="hint">Нет — сначала «Подготовить просмотр»</span>'}</td></tr>
          <tr><th>Score</th><td>${c.score ?? 0} / 100 ${c.stars ? `· ★ ${c.stars}` : ''}</td></tr>
          <tr><th>Статус</th><td>${statusBadge(c.status)}</td></tr>
          <tr><th>Демо</th><td>${p.site_url ? `<a href="${esc(p.site_url)}" target="_blank" rel="noreferrer">${esc(p.site_label)} ↗</a>` : `<span class="hint">${esc(p.label)}: ${esc(p.reason)}</span>`}</td></tr>
          ${p.local_preview_url ? `<tr><th>Local preview</th><td><a href="${esc(p.local_preview_url)}" target="_blank" rel="noreferrer">Локальная сборка ↗</a></td></tr>` : ''}
          ${c.repo_url ? `<tr><th>Исходный код</th><td><a href="${esc(c.repo_url)}" target="_blank" rel="noreferrer">${esc(c.repo_url.replace('https://github.com/', ''))} ↗</a></td></tr>` : ''}
          ${!c.repo_url && source ? `<tr><th>Страница шаблона</th><td><a href="${esc(source)}" target="_blank" rel="noreferrer">Открыть источник ↗</a></td></tr>` : ''}
          ${c.download_url ? `<tr><th>Архив</th><td><a href="${esc(c.download_url)}" target="_blank" rel="noreferrer">Скачать бесплатную версию ↗</a></td></tr>` : ''}
          ${c.pinned_commit ? `<tr><th>Commit</th><td><code>${esc(c.pinned_commit.slice(0, 12))}</code></td></tr>` : ''}
        </table>
        <div class="kicker muted" style="margin-top:16px">Недостающие функции</div>
        <ul class="missing-list">${(c.missing || []).map((m) => `<li>${esc(m)}</li>`).join('') || '<li>Не обнаружено — сверить вручную.</li>'}</ul>
      </aside>
    </div>
    <div class="detail-actions">
      ${p.ready ? `<button class="btn btn-accent btn-sm" data-viewer-detail="${esc(c.id)}">Смотреть дизайн</button>` : `<button class="btn btn-accent btn-sm" data-prepare-modal="${esc(c.id)}">Подготовить просмотр</button>`}
      ${onSite}
      ${sourceLink}
      ${p.ready ? `<button class="btn btn-ghost btn-sm" data-capture-modal="${esc(c.id)}">Переснять экраны</button>` : ''}
      <span style="flex:1"></span>
      ${c.status === 'OWNER_APPROVED' ? '<span class="badge accent">Утверждён</span>' : `<button class="btn btn-accent btn-sm" id="open-approve" ${p.ready ? '' : 'disabled title="Нужны реальные снимки главной 1440 и 390"'}>Утвердить этот шаблон</button>`}
    </div>
    <div class="form-actions" style="margin-top:10px;align-items:center;gap:8px">
      <span class="hint" style="flex:1 1 100%">Next.js/React/Vite без публичного демо: запустите сборку локально, укажите адрес и нажмите «Подготовить просмотр».</span>
      <input id="local-preview-url" class="input" style="max-width:320px" placeholder="http://127.0.0.1:3100" value="${esc(p.local_preview_url || '')}">
      <button class="btn btn-ghost btn-sm" id="save-local-preview">Проверить и сохранить</button>
    </div>
    <div id="modal-job-panel"></div>
    <div id="approve-box"></div>
  `;
  const root = $('#modal-root');
  root.innerHTML = `<div class="modal-backdrop"><div class="modal" role="dialog" aria-modal="true">
    <div class="modal-head"><div><div class="kicker">${esc(c.source)} · ${esc(c.license)}</div><h2>${esc(c.name)}</h2></div><button class="modal-close" data-close>×</button></div>
    <div class="modal-body">${body}</div>
  </div></div>`;
  root.querySelector('[data-close]').onclick = closeModal;
  root.querySelector('.modal-backdrop').addEventListener('click', (e) => { if (e.target.classList.contains('modal-backdrop')) closeModal(); });
  root.querySelector('#save-local-preview').onclick = async () => {
    const btn = root.querySelector('#save-local-preview');
    btn.disabled = true; btn.textContent = 'Проверяю…';
    try {
      await api(`/api/projects/${project.id}/candidates/${c.id}/preview`, {
        method: 'POST', body: { url: root.querySelector('#local-preview-url').value.trim() },
      });
      const data = await api(`/api/projects/${project.id}`);
      S.project = data.project;
      openDetail(S.project, c.id);
      toast('Local preview сохранён');
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false; btn.textContent = 'Проверить и сохранить';
    }
  };
  document.addEventListener('keydown', escClose);
  renderDetailShot(c);
  root.querySelectorAll('[data-page]').forEach((b) => b.addEventListener('click', () => {
    S.detail.page = b.dataset.page;
    root.querySelectorAll('[data-page]').forEach((x) => x.style.cssText = '');
    b.style.cssText = 'background:var(--ink);color:#fff;border-color:var(--ink)';
    renderDetailShot(c);
  }));
  root.querySelectorAll('[data-width]').forEach((b) => b.addEventListener('click', () => {
    S.detail.width = Number(b.dataset.width);
    root.querySelectorAll('[data-width]').forEach((x) => x.style.cssText = '');
    b.style.cssText = 'background:var(--ink);color:#fff;border-color:var(--ink)';
    renderDetailShot(c);
  }));
  root.querySelector('[data-capture-modal]')?.addEventListener('click', async () => {
    closeModal();
    await captureAll(project, [c.id]);
  });
  root.querySelector('[data-viewer-detail]')?.addEventListener('click', () => {
    const ids = readyCandidates(project).map((x) => x.id);
    const index = Math.max(0, ids.indexOf(c.id));
    closeModal();
    openViewer(project, ids, index, { page: 'home', width: 1440 });
  });
  root.querySelector('[data-prepare-modal]')?.addEventListener('click', () => preparePreview(project, c));
  $('#open-approve')?.addEventListener('click', () => openApprove(project, c));
}

function renderDetailShot(c) {
  const el = $('#detail-shot');
  if (!el) return;
  const { page, width } = S.detail;
  const shot = shotFor(c, page, width);
  if (shot) {
    el.innerHTML = `<div class="shot-frame ${width === 390 ? 'is-mobile' : ''}"><img src="${mediaUrl(shot.path)}" alt="${esc(c.name)} — ${esc(PAGE_LABEL[page] || page)} @ ${width}px"></div>`;
  } else {
    const recorded = (c.screenshots || []).find((s) => s.page === page && Number(s.width) === Number(width));
    el.innerHTML = `<div class="shot-frame shot-empty"><strong>Снимок недоступен</strong><span>${esc(recorded?.error || 'Для этой страницы нет реального браузерного снимка.')}</span><span>Студия не подменяет недоступную страницу сгенерированным макетом.</span></div>`;
  }
}

function openSelectionConfirm(project, c, { fromViewer = false } = {}) {
  const p = previewOf(c);
  if (!p.ready) {
    toast('Сначала подготовьте реальные снимки главной 1440 и 390', true);
    return;
  }
  const shot = shotFor(c, 'home', 1440) || shotFor(c, 'home', 390);
  const original = p.site_url
    ? { url: p.site_url, label: p.site_label }
    : (c.repo_url ? { url: c.repo_url, label: 'Исходный код' } : null);
  const root = $('#modal-root');
  if (!root) return;
  closeModal();
  root.innerHTML = `<div class="modal-backdrop selection-backdrop ${fromViewer ? 'is-over-viewer' : ''}">
    <div class="selection-modal" role="dialog" aria-modal="true" aria-labelledby="selection-title">
      <button class="modal-close selection-close" data-close-selection aria-label="Закрыть">×</button>
      <div class="selection-preview">
        ${shot ? `<img src="${mediaUrl(shot.path)}" alt="${esc(c.name)} — выбранный шаблон">` : '<div class="shot-empty">Нет реального снимка</div>'}
      </div>
      <div class="selection-content">
        <div class="kicker">Решение владельца</div>
        <h2 id="selection-title">Выбрать этот шаблон?</h2>
        <p class="selection-name">${esc(c.name)}</p>
        <p class="hint">После подтверждения будет зафиксирован выбранный шаблон, его версия, лицензия и снимки; студия создаст <code>TEMPLATE-LOCK.md</code>. Это ручное решение, его можно изменить только новым подтверждением.</p>
        <div class="chip-row" style="margin:14px 0">
          ${licenseBadge(c)}
          <span class="badge">${p.captured_shots} снимков · ${p.captured_count} стр.</span>
          ${isShortlist(c) ? '<span class="badge accent">Финалист KTM</span>' : ''}
        </div>
        ${original ? `<a class="btn btn-ghost btn-sm" href="${esc(original.url)}" target="_blank" rel="noreferrer">${esc(original.label)} ↗</a>` : ''}
        ${sourceUrl(c) && sourceUrl(c) !== p.site_url ? `<a class="btn btn-ghost btn-sm" href="${esc(sourceUrl(c))}" target="_blank" rel="noreferrer">Исходный код ↗</a>` : ''}
        <div class="field" style="margin-top:16px"><label>Комментарий к решению (необязательно)</label><textarea class="textarea" id="approve-notes" placeholder="Например: выбрано за сильную сетку каталога и мобильную навигацию"></textarea></div>
        <div class="selection-actions">
          <button class="btn btn-accent" id="confirm-approve">Подтвердить выбор</button>
          <button class="btn btn-ghost" id="cancel-approve">Отмена</button>
        </div>
      </div>
    </div>
  </div>`;
  const close = () => closeModal();
  root.querySelectorAll('[data-close-selection], #cancel-approve').forEach((b) => b.addEventListener('click', close));
  root.querySelector('#confirm-approve').onclick = async () => {
    const btn = root.querySelector('#confirm-approve');
    btn.disabled = true; btn.textContent = 'Фиксирую версию…';
    try {
      const data = await api(`/api/projects/${project.id}/approve`, {
        method: 'POST',
        body: { candidateId: c.id, notes: root.querySelector('#approve-notes').value },
      });
      S.project = data.project;
      S.projects = S.projects.map((x) => x.id === project.id ? { ...x, status: data.project.status } : x);
      closeModal();
      if (S.viewer) {
        S.viewer = null;
        document.body.classList.remove('viewer-open');
        $('#viewer-root').innerHTML = '';
        document.removeEventListener('keydown', viewerKeys);
      }
      renderNav();
      toast(`Выбран и утверждён: ${c.name}`);
      location.hash = `#/p/${project.id}/lock`;
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false;
      btn.textContent = 'Подтвердить выбор';
    }
  };
  document.addEventListener('keydown', escClose);
}

function openApprove(project, c) {
  openSelectionConfirm(project, c);
}

function closeModal() {
  $('#modal-root').innerHTML = '';
  document.removeEventListener('keydown', escClose);
}
function escClose(e) { if (e.key === 'Escape') closeModal(); }

const SHORTLIST_NOTES = {
  'thefrontkit/nextjs-ecommerce-starter': 'Тёмный editorial и самый сильный визуальный характер. Полный storefront, но без готовых RU/EN/KA и резерва.',
  'Blazity/enterprise-commerce': 'Плотный tech-каталог с фасетами и cart drawer. Требует Shopify + Algolia.',
  'GreatStackDev/gocart': 'Пастельный gadget-магазин с мягкой 3D-подачей. Фильтры и каталог придётся достроить.',
};

function capturedPages(c, width = null) {
  const order = ['home', 'catalogue', 'product', 'cart', 'menu'];
  const pages = [...new Set((c.screenshots || [])
    .filter((s) => s.status === 'captured' && (!width || Number(s.width) === Number(width)))
    .map((s) => s.page))];
  return pages.sort((a, b) => {
    const ia = order.indexOf(a); const ib = order.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
}

function commonCapturedPages(cands, width = null) {
  if (!cands.length) return [];
  const sets = cands.map((c) => new Set(capturedPages(c, width)));
  return capturedPages(cands[0], width).filter((p) => sets.every((set) => set.has(p)));
}

function compareViewKey(projectId) {
  return `studio-compare-view-${projectId}`;
}

function loadCompareView(project) {
  try {
    const saved = JSON.parse(localStorage.getItem(compareViewKey(project.id)) || 'null');
    if (saved && saved.page) S.compareView.page = saved.page;
    if (saved && [1440, 390].includes(Number(saved.width))) S.compareView.width = Number(saved.width);
  } catch { /* keep defaults */ }
}

function saveCompareView(project) {
  localStorage.setItem(compareViewKey(project.id), JSON.stringify(S.compareView));
}

function demoTarget(c) {
  const p = previewOf(c);
  if (p.site_url) return { url: p.site_url, label: `${p.site_label} ↗` };
  return null;
}

/* ---------------- Compare ---------------- */
function renderCompare(project) {
  const ids = S.compare.filter((id) => {
    const c = project.candidates.find((x) => x.id === id);
    return c && previewOf(c).ready;
  });
  const cands = ids.map((id) => project.candidates.find((c) => c.id === id)).filter(Boolean);
  const pages = commonCapturedPages(cands);
  if (pages.length && !pages.includes(S.compareView.page)) S.compareView.page = pages.includes('home') ? 'home' : pages[0];
  const page = S.compareView.page;
  const width = S.compareView.width;

  const body = cands.length >= 2 ? `
    <div class="compare-intro">
      <div>
        <div class="kicker">Визуальное сравнение</div>
        <h2 class="compare-title">Сначала рассмотрите дизайн — потом сравнивайте</h2>
        <p class="hint">Откройте каждый вариант крупно. Ниже — только обзорные фрагменты; полный снимок доступен в просмотрщике.</p>
      </div>
      <button class="btn btn-ghost btn-sm" id="clear-compare">Очистить</button>
    </div>
    <div class="compare-viewbar">
      <div class="compare-pages" role="tablist" aria-label="Страница сравнения">
        ${pages.map((p) => `<button class="chip ${p === page ? 'is-active' : ''}" data-cmp-global-page="${esc(p)}" role="tab" aria-selected="${p === page}">${esc(PAGE_LABEL[p] || p)}</button>`).join('')}
      </div>
      <div class="compare-widths" role="group" aria-label="Ширина сравнения">
        <button class="chip ${width === 1440 ? 'is-active' : ''}" data-cmp-global-width="1440">Desktop 1440</button>
        <button class="chip ${width === 390 ? 'is-active' : ''}" data-cmp-global-width="390">Mobile 390</button>
      </div>
    </div>
    <div class="compare-stage">
      ${cands.map((c, i) => compareCard(c, project, page, width, i, ids)).join('')}
    </div>
    <details class="compare-tech">
      <summary>Технические детали, источники и Score <span class="hint">— второстепенно</span></summary>
      <div class="table-scroll"><table class="compare-table">
        <thead><tr><th>Критерий</th>${cands.map((c) => `<th>${esc(c.name)}</th>`).join('')}</tr></thead>
        <tbody>
          ${[
            ['Источник', (c) => esc(c.source)],
            ['Лицензия', (c) => licenseBadge(c)],
            ['Стек', (c) => esc(c.stack || '—')],
            ['Заявлено в исходниках', (c) => (c.pages || []).map((p) => PAGE_LABEL[p] || p).join(', ') || '—'],
            ['Реальные экраны', (c) => previewOf(c).captured_pages.map((p) => PAGE_LABEL[p] || p).join(', ') || '—'],
            ['Снимки', (c) => `${previewOf(c).captured_shots} шт.`],
            ['Недостающие функции', (c) => `${(c.missing || []).length}`],
            ['Score', (c) => `${c.score ?? 0}/100`],
            ['Статус', (c) => statusBadge(c.status)],
          ].map(([label, fn]) => `<tr><th>${label}</th>${cands.map((c) => `<td>${fn(c)}</td>`).join('')}</tr>`).join('')}
        </tbody>
      </table></div>
    </details>
    <p class="hint compare-footnote">Score — справочная величина по требованиям брифа, а не решение за владельца. Утверждение выполняется вручную в карточке шаблона.</p>
  ` : emptyState('Нужно выбрать два шаблона', 'Отметьте 2–3 варианта в галерее и вернитесь в сравнение.', `<a class="btn btn-accent" href="#/p/${esc(project.id)}/templates">К галерее</a>`);
  renderShell(project, 'compare', body);

  $('#clear-compare')?.addEventListener('click', () => {
    S.compare = [];
    localStorage.setItem(`studio-compare-${project.id}`, '[]');
    renderCompare(project);
  });
  document.querySelectorAll('[data-cmp-global-page]').forEach((b) => b.addEventListener('click', () => {
    S.compareView.page = b.dataset.cmpGlobalPage;
    saveCompareView(project);
    renderCompare(project);
  }));
  document.querySelectorAll('[data-cmp-global-width]').forEach((b) => b.addEventListener('click', () => {
    S.compareView.width = Number(b.dataset.cmpGlobalWidth);
    saveCompareView(project);
    renderCompare(project);
  }));
  document.querySelectorAll('[data-viewer-open]').forEach((b) => b.addEventListener('click', () => {
    const index = Math.max(0, ids.indexOf(b.dataset.viewerOpen));
    openViewer(project, ids, index, { page, width });
  }));
  document.querySelectorAll('[data-cmp-detail]').forEach((b) => b.addEventListener('click', () => openDetail(project, b.dataset.cmpDetail)));
}

function compareCard(c, project, page, width, index, ids) {
  const shot = shotFor(c, page, width);
  const note = SHORTLIST_NOTES[c.source_key] || c.description || 'Сравните композицию, типографику и плотность на реальном снимке.';
  const demo = demoTarget(c);
  const media = shot
    ? `<button class="compare-card-media" data-viewer-open="${esc(c.id)}" aria-label="Посмотреть ${esc(c.name)} крупно">
         <img src="${mediaUrl(shot.path)}" alt="${esc(c.name)} — ${esc(PAGE_LABEL[page] || page)} @ ${width}px" loading="lazy">
         <span class="compare-open-hint">Открыть крупно ↗</span>
       </button>`
    : `<div class="compare-card-media is-empty"><div class="shot-empty"><strong>Нет снимка ${esc(PAGE_LABEL[page] || page)}</strong><span>Студия не подменяет страницу макетом.</span></div></div>`;
  return `<article class="compare-card">
    <div class="compare-card-head">
      <div class="compare-card-kicker">${esc(c.source)} · ${esc(c.license)}</div>
      <h3>${esc(c.name)}</h3>
    </div>
    ${media}
    <div class="compare-card-body">
      <p class="compare-card-note">${esc(note)}</p>
      <div class="compare-card-meta"><span>Score ${c.score ?? 0}</span>${c.stars ? `<span>★ ${c.stars}</span>` : ''}<span>${(c.screenshots || []).filter((s) => s.status === 'captured').length} снимков</span></div>
      <div class="compare-card-actions">
        ${shot ? `<button class="btn btn-accent btn-sm" data-viewer-open="${esc(c.id)}">Посмотреть дизайн →</button>` : `<button class="btn btn-ghost btn-sm" data-cmp-detail="${esc(c.id)}">Открыть карточку</button>`}
        ${demo ? `<a class="btn btn-ghost btn-sm" href="${esc(demo.url)}" target="_blank" rel="noreferrer">${esc(demo.label)}</a>` : ''}
        <button class="chip" data-cmp-detail="${esc(c.id)}">Детали</button>
      </div>
    </div>
  </article>`;
}

/* ---------------- Full-screen viewer ---------------- */
function openViewer(project, ids, index, { page, width, origin } = {}) {
  const c = project.candidates.find((x) => x.id === ids[index]);
  if (!c) return;
  const available = capturedPages(c, width || S.compareView.width);
  S.viewer = {
    ids: ids.slice(),
    index,
    page: available.includes(page) ? page : (available.includes('home') ? 'home' : available[0]),
    width: width || S.compareView.width,
    zoom: 'fit',
    origin: origin || (S.view === 'compare' ? 'compare' : 'templates'),
    returnFocus: document.activeElement,
    scrollY: window.scrollY,
  };
  document.body.classList.add('viewer-open');
  renderViewer(project);
}

function viewerCandidate(project) {
  return project.candidates.find((c) => c.id === S.viewer?.ids[S.viewer.index]);
}

function viewerStep(project, delta) {
  if (!S.viewer) return;
  const n = S.viewer.ids.length;
  S.viewer.index = (S.viewer.index + delta + n) % n;
  const c = viewerCandidate(project);
  if (!c) return;
  const available = capturedPages(c, S.viewer.width);
  if (!available.includes(S.viewer.page)) S.viewer.page = available.includes('home') ? 'home' : available[0];
  S.compareView.page = S.viewer.page;
  saveCompareView(project);
  renderViewer(project);
}

function closeViewer(project) {
  if (!S.viewer) return;
  const focus = S.viewer.returnFocus;
  const scrollY = S.viewer.scrollY || 0;
  const origin = S.viewer.origin || 'compare';
  S.viewer = null;
  document.body.classList.remove('viewer-open');
  $('#viewer-root').innerHTML = '';
  document.removeEventListener('keydown', viewerKeys);
  if (project) {
    if (origin === 'templates') renderTemplates(project);
    else renderCompare(project);
  }
  requestAnimationFrame(() => {
    window.scrollTo(0, scrollY);
    try { focus?.focus?.(); } catch { /* element may be gone */ }
  });
}

function viewerKeys(e) {
  if (!S.viewer) return;
  if ($('#modal-root')?.querySelector('.selection-modal')) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    closeViewer(S.project);
    return;
  }
  if (e.target?.closest('input, textarea, select')) return;
  if (e.key === 'ArrowLeft') {
    e.preventDefault();
    viewerStep(S.project, -1);
  } else if (e.key === 'ArrowRight') {
    e.preventDefault();
    viewerStep(S.project, 1);
  }
}

function renderViewer(project) {
  const root = $('#viewer-root');
  const v = S.viewer;
  if (!root || !v) return;
  const c = viewerCandidate(project);
  if (!c) { closeViewer(project); return; }
  const selected = S.project?.selection?.candidate_id === c.id;
  const available = capturedPages(c, v.width);
  if (available.length && !available.includes(v.page)) v.page = available.includes('home') ? 'home' : available[0];
  const shot = shotFor(c, v.page, v.width);
  const demo = demoTarget(c);
  const pageLabel = PAGE_LABEL[v.page] || v.page;
  const canvasStyle = v.zoom === 'actual'
    ? `width:${v.width}px;max-width:none`
    : `width:100%;max-width:${v.width}px`;
  const imageStyle = v.zoom === 'actual'
    ? `width:${v.width}px;max-width:none`
    : 'width:100%;max-width:100%';

  root.innerHTML = `<div class="viewer" role="dialog" aria-modal="true" aria-label="${esc(c.name)} — просмотр дизайна">
    <header class="viewer-head">
      <div class="viewer-head-main">
        <div class="viewer-kicker">${esc(c.source)} · ${esc(c.license)} · ${v.index + 1} / ${v.ids.length}</div>
        <h2>${esc(c.name)}</h2>
        <div class="viewer-caption">${esc(pageLabel)} · ${v.width} px · ${v.zoom === 'actual' ? '100%' : 'по ширине'}${selected ? ' · выбран и утверждён' : ''}</div>
      </div>
      <div class="viewer-head-actions">
        ${selected ? `<button class="btn btn-accent btn-sm" data-viewer-build>Подготовить проект →</button>` : `<button class="btn btn-accent btn-sm" data-viewer-select="${esc(c.id)}">Выбрать этот шаблон</button>`}
        ${demo ? `<a class="btn btn-ghost btn-sm viewer-demo" href="${esc(demo.url)}" target="_blank" rel="noreferrer">${esc(demo.label)}</a>` : ''}
        <button class="btn btn-accent btn-sm viewer-close" data-viewer-close title="Закрыть просмотр (Esc)">Назад к сравнению ×</button>
      </div>
    </header>
    <div class="viewer-toolbar">
      <div class="viewer-pages" role="tablist" aria-label="Страница просмотра">
        ${available.map((p) => `<button class="chip ${p === v.page ? 'is-active' : ''}" data-viewer-page="${esc(p)}" role="tab" aria-selected="${p === v.page}">${esc(PAGE_LABEL[p] || p)}</button>`).join('')}
      </div>
      <div class="viewer-controls">
        <div class="segmented" role="group" aria-label="Ширина">
          <button class="${v.width === 1440 ? 'is-active' : ''}" data-viewer-width="1440">Desktop 1440</button>
          <button class="${v.width === 390 ? 'is-active' : ''}" data-viewer-width="390">Mobile 390</button>
        </div>
        <div class="segmented" role="group" aria-label="Масштаб">
          <button class="${v.zoom === 'fit' ? 'is-active' : ''}" data-viewer-zoom="fit">По ширине</button>
          <button class="${v.zoom === 'actual' ? 'is-active' : ''}" data-viewer-zoom="actual">100%</button>
        </div>
        <div class="viewer-nav">
          <button class="btn btn-ghost btn-sm" data-viewer-prev title="Предыдущий шаблон (←)">← <span>Предыдущий</span></button>
          <button class="btn btn-ghost btn-sm" data-viewer-next title="Следующий шаблон (→)"><span>Следующий</span> →</button>
        </div>
      </div>
    </div>
    <div class="viewer-progress"><i id="viewer-progress-bar"></i></div>
    <div class="viewer-scroll-hint" id="viewer-scroll-hint">Прокрутите страницу ↓</div>
    <div class="viewer-stage" id="viewer-stage">
      <div class="viewer-canvas" style="${canvasStyle}">
        ${shot ? `<img class="viewer-img" src="${mediaUrl(shot.path)}" alt="${esc(c.name)} — ${esc(pageLabel)} @ ${v.width}px" style="${imageStyle}">` : `<div class="viewer-empty"><strong>Нет реального снимка «${esc(pageLabel)}» @ ${v.width}px</strong><span>Выберите другую страницу или ширину. Студия не подменяет отсутствующий снимок AI-макетом.</span></div>`}
      </div>
    </div>
  </div>`;

  root.querySelector('[data-viewer-close]').onclick = () => closeViewer(project);
  root.querySelector('[data-viewer-prev]').onclick = () => viewerStep(project, -1);
  root.querySelector('[data-viewer-next]').onclick = () => viewerStep(project, 1);
  root.querySelector('[data-viewer-select]')?.addEventListener('click', () => openSelectionConfirm(project, c, { fromViewer: true }));
  root.querySelector('[data-viewer-build]')?.addEventListener('click', () => {
    closeViewer(project);
    location.hash = `#/p/${project.id}/lock`;
  });
  root.querySelectorAll('[data-viewer-page]').forEach((b) => b.addEventListener('click', () => {
    S.viewer.page = b.dataset.viewerPage;
    S.compareView.page = S.viewer.page;
    saveCompareView(project);
    renderViewer(project);
  }));
  root.querySelectorAll('[data-viewer-width]').forEach((b) => b.addEventListener('click', () => {
    S.viewer.width = Number(b.dataset.viewerWidth);
    S.compareView.width = S.viewer.width;
    const cNow = viewerCandidate(project);
    const pagesNow = capturedPages(cNow, S.viewer.width);
    if (!pagesNow.includes(S.viewer.page)) S.viewer.page = pagesNow.includes('home') ? 'home' : pagesNow[0];
    S.compareView.page = S.viewer.page;
    saveCompareView(project);
    renderViewer(project);
  }));
  root.querySelectorAll('[data-viewer-zoom]').forEach((b) => b.addEventListener('click', () => {
    S.viewer.zoom = b.dataset.viewerZoom;
    renderViewer(project);
  }));
  const stageEl = root.querySelector('#viewer-stage');
  const barEl = root.querySelector('#viewer-progress-bar');
  const hintEl = root.querySelector('#viewer-scroll-hint');
  const updateScroll = () => {
    if (!stageEl) return;
    const max = stageEl.scrollHeight - stageEl.clientHeight;
    const pct = max > 0 ? Math.min(100, Math.max(0, (stageEl.scrollTop / max) * 100)) : 0;
    if (barEl) barEl.style.width = `${pct}%`;
    if (hintEl) hintEl.classList.toggle('is-hidden', max <= 40 || stageEl.scrollTop > 24);
  };
  stageEl?.addEventListener('scroll', updateScroll, { passive: true });
  root.querySelector('.viewer-img')?.addEventListener('load', updateScroll);
  updateScroll();
  document.removeEventListener('keydown', viewerKeys);
  document.addEventListener('keydown', viewerKeys);
  root.querySelector('[data-viewer-close]')?.focus();
}

/* ---------------- Lock ---------------- */
function renderLock(project) {
  const lock = project.lock;
  const body = lock ? `
    <div class="toolbar">
      <div class="chip-row"><span class="badge accent">Выбран и утверждён: ${esc(project.selection?.candidate?.name || '')}</span><span class="badge ok">TEMPLATE-LOCK создан</span><span class="badge">${fmtDate(lock.created_at)}</span></div>
      <div class="chip-row">
        <button class="btn btn-ghost btn-sm" id="download-lock">Скачать .md</button>
        <button class="btn btn-accent btn-sm" id="build-btn">Подготовить проект →</button>
      </div>
    </div>
    <div id="job-panel"></div>
    <div class="doc">${md(lock.content_md)}</div>
  ` : emptyState('Дизайн ещё не зафиксирован', 'Утвердите шаблон в карточке — студия создаст TEMPLATE-LOCK с защищённой композицией, версией и лицензией.', `<a class="btn btn-accent" href="#/p/${esc(project.id)}/templates">Выбрать шаблон</a>`);
  renderShell(project, 'lock', body);

  $('#download-lock')?.addEventListener('click', () => {
    const blob = new Blob([lock.content_md], { type: 'text/markdown' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'TEMPLATE-LOCK.md';
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $('#build-btn')?.addEventListener('click', () => startBuild(project));
}

async function startBuild(project) {
  const panel = $('#job-panel');
  if (panel) panel.innerHTML = '<div class="job-panel"><div class="job-head"><strong>Создаю рабочую папку проекта…</strong><span class="badge">running</span></div><div class="job-log" id="job-log"></div><div class="progress-bar"><i></i></div></div>';
  try {
    const { jobId } = await api(`/api/projects/${project.id}/build`, { method: 'POST' });
    await pollJob(jobId, {
      onLog: (job) => {
        const log = $('#job-log');
        if (log) log.innerHTML = job.log.slice(-40).map((l) => `<div><span class="t">${new Date(l.at).toLocaleTimeString('ru-RU')}</span>${esc(l.message)}</div>`).join('');
      },
      onDone: async () => {
        await refreshProject(project.id);
        toast('Рабочая основа и handoff созданы');
        location.hash = `#/p/${project.id}/build`;
      },
    });
  } catch (err) { toast(err.message, true); }
}

/* ---------------- Build / Local runtime ---------------- */
const RUNTIME_STATUS = {
  READY: ['Готов к запуску', ''],
  AUTHORIZATION_REQUIRED: ['Нужно разрешение', 'warn'],
  INSTALLING: ['Установка зависимостей', 'warn'],
  STARTING: ['Запуск', 'warn'],
  RUNNING: ['Работает', 'ok'],
  STOPPING: ['Остановка', 'warn'],
  STOPPED: ['Остановлен', ''],
  ERROR: ['Ошибка', 'err'],
  UNSUPPORTED: ['Нужна интеграция', 'err'],
};

function runtimeStatusBadge(status) {
  const [label, cls] = RUNTIME_STATUS[status] || [status || 'Неизвестно', ''];
  return `<span class="badge ${cls}">${esc(label)}</span>`;
}

function runtimeLogsHtml(logs = []) {
  const rows = logs.slice(-35).map((entry) => `<div><span class="t">${new Date(entry.at).toLocaleTimeString('ru-RU')}</span>${esc(entry.message)}</div>`).join('');
  return `<details class="runtime-logs" ${logs.length ? '' : 'open'}><summary>Журнал запуска · ${logs.length}</summary><pre>${rows || 'Пока пусто'}</pre></details>`;
}

function runtimePanelHtml(project, build, runtime) {
  const status = runtime?.status || 'READY';
  const busy = ['INSTALLING', 'STARTING', 'STOPPING'].includes(status);
  const unsupported = status === 'UNSUPPORTED' || runtime?.supported === false;
  const running = status === 'RUNNING' && runtime?.url;
  const showStart = !unsupported && !busy && !running;
  const auth = runtime?.requiresAuthorization;
  const message = unsupported
    ? (runtime?.reason || 'Для этого проекта нет поддерживаемого адаптера запуска.')
    : running
      ? `Локальный сайт работает. Открывайте его в браузере; процесс управляется студией.`
      : status === 'ERROR'
        ? (runtime?.error || 'Запуск завершился ошибкой. Повторите попытку и посмотрите журнал.')
        : status === 'AUTHORIZATION_REQUIRED' || auth
          ? 'Перед первым запуском нужно однократное разрешение на установку зависимостей и запуск скриптов выбранного шаблона.'
          : status === 'STOPPED'
            ? 'Сайт остановлен. Повторный запуск не требует повторной установки зависимостей.'
            : 'Проект подготовлен. Нажмите «Запустить проект» — студия сама установит зависимости и поднимет локальный сервер.';
  return `
    <div class="runtime-panel">
      <div class="runtime-hero">
        <div>
          <div class="kicker muted">Локальный запуск</div>
          <div class="chip-row" style="margin:8px 0">${runtimeStatusBadge(status)}<span class="badge">${esc(runtime?.stackLabel || 'определяю стек…')}</span></div>
          <p class="runtime-message">${esc(message)}</p>
          ${running ? `<p class="runtime-url"><a href="${esc(runtime.url)}" target="_blank" rel="noreferrer">${esc(runtime.url)} ↗</a></p>` : ''}
        </div>
        <div class="chip-row runtime-actions">
          ${running ? `<a class="btn btn-accent" id="runtime-open" href="${esc(runtime.url)}" target="_blank" rel="noreferrer">Открыть сайт ↗</a><button class="btn btn-ghost" id="runtime-stop">Остановить</button><button class="btn btn-ghost btn-sm" id="runtime-restart">Перезапустить</button>` : ''}
          ${showStart ? `<button class="btn btn-accent" id="runtime-start">${status === 'ERROR' ? 'Повторить запуск' : 'Запустить проект'}</button>` : ''}
          ${busy ? `<span class="badge warn">Процесс выполняется…</span>` : ''}
        </div>
      </div>
      ${unsupported ? '<p class="hint">Исходники и контракт сохранены. Для запуска нужен адаптер поддерживаемого стека (static, Vite или Next.js) либо интеграция.</p>' : ''}
      ${runtime?.error && status !== 'UNSUPPORTED' ? `<p class="runtime-error">${esc(runtime.error)}</p>` : ''}
      ${runtimeLogsHtml(runtime?.logs || [])}
    </div>`;
}

async function loadRuntime(project, build) {
  const panel = $('#runtime-panel');
  if (!panel || !build) return;
  panel.innerHTML = '<div class="runtime-panel"><p class="hint">Проверяю локальный runtime…</p></div>';
  try {
    const data = await api(`/api/projects/${encodeURIComponent(project.id)}/runtime?buildId=${encodeURIComponent(build.id)}`);
    const runtime = data.runtime;
    panel.innerHTML = runtimePanelHtml(project, build, runtime);
    $('#runtime-start')?.addEventListener('click', () => {
      if (runtime.requiresAuthorization) openRuntimeConsent(project, build, runtime);
      else startRuntime(project, build, false);
    });
    $('#runtime-open')?.addEventListener('click', (e) => {
      // Let the browser own the new tab; if the popup is blocked the URL remains clickable below.
      e.currentTarget.setAttribute('aria-label', 'Открыть локальный сайт');
    });
    $('#runtime-stop')?.addEventListener('click', () => stopRuntimeUi(project, build));
    $('#runtime-restart')?.addEventListener('click', () => restartRuntimeUi(project, build));
  } catch (err) {
    panel.innerHTML = `<div class="runtime-panel"><p class="runtime-error">${esc(err.message)}</p><button class="btn btn-ghost btn-sm" id="runtime-retry">Проверить снова</button></div>`;
    $('#runtime-retry')?.addEventListener('click', () => loadRuntime(project, build));
  }
}

function openRuntimeConsent(project, build, runtime) {
  closeModal();
  const modal = $('#modal-root');
  modal.innerHTML = `<div class="modal-backdrop selection-backdrop"><div class="modal runtime-consent" role="dialog" aria-modal="true" aria-labelledby="runtime-consent-title">
    <div class="modal-head"><div><div class="kicker">Однократное разрешение</div><h2 id="runtime-consent-title">Разрешить запуск проекта?</h2></div><button class="modal-close" data-runtime-consent-close aria-label="Закрыть">×</button></div>
    <div class="modal-body">
      <p>Студия установит зависимости из <code>package.json</code> и запустит dev-сервер выбранного шаблона в его рабочей папке. Это сторонний код; он не получает переменные SAPUN, SSH/GitHub/Gmail-токены и доступ к production.</p>
      <p class="hint">На macOS полноценная системная песочница для Node-процессов недоступна. Разрешение сохраняется только для сборки <code>${esc(build.id)}</code> и не передаётся другим проектам; оно не отзывается автоматически при остановке.</p>
      <p class="hint">Стек: <strong>${esc(runtime.stackLabel)}</strong> · рабочая папка: <code>${esc(runtime.runtimeDir || build.workspace_path)}</code></p>
      <div class="chip-row" style="margin-top:18px"><button class="btn btn-accent" id="runtime-consent-run">Разрешить и запустить</button><button class="btn btn-ghost" id="runtime-consent-cancel">Отмена</button></div>
    </div>
  </div></div>`;
  const close = () => closeModal();
  modal.querySelectorAll('[data-runtime-consent-close], #runtime-consent-cancel').forEach((b) => b.addEventListener('click', close));
  $('#runtime-consent-run').onclick = () => { closeModal(); startRuntime(project, build, true); };
  document.addEventListener('keydown', escClose);
}

async function startRuntime(project, build, authorized) {
  const panel = $('#job-panel');
  if (panel) panel.innerHTML = '<div class="job-panel"><div class="job-head"><strong>Запускаю локальный сайт…</strong><span class="badge">running</span></div><div class="job-log" id="job-log"></div><div class="progress-bar"><i></i></div></div>';
  try {
    const { jobId } = await api(`/api/projects/${encodeURIComponent(project.id)}/runtime/start`, {
      method: 'POST', body: { buildId: build.id, authorized: Boolean(authorized) },
    });
    await pollJob(jobId, {
      onLog: (job) => {
        const log = $('#job-log');
        if (log) log.innerHTML = job.log.slice(-30).map((l) => `<div><span class="t">${new Date(l.at).toLocaleTimeString('ru-RU')}</span>${esc(l.message)}</div>`).join('');
      },
      onDone: async () => {
        await loadRuntime(project, build);
        toast('Локальный сайт запущен');
      },
    });
  } catch (err) {
    await loadRuntime(project, build);
    toast(err.message, true);
  }
}

async function stopRuntimeUi(project, build) {
  try {
    const data = await api(`/api/projects/${encodeURIComponent(project.id)}/runtime/stop`, { method: 'POST', body: { buildId: build.id } });
    await loadRuntime(project, build);
    toast(data.runtime?.status === 'STOPPED' ? 'Сайт остановлен' : 'Процесс остановлен');
  } catch (err) {
    toast(err.message, true);
    await loadRuntime(project, build);
  }
}

async function restartRuntimeUi(project, build) {
  try {
    const { jobId } = await api(`/api/projects/${encodeURIComponent(project.id)}/runtime/restart`, { method: 'POST', body: { buildId: build.id } });
    const panel = $('#job-panel');
    if (panel) panel.innerHTML = '<div class="job-panel"><div class="job-head"><strong>Перезапускаю локальный сайт…</strong><span class="badge">running</span></div><div class="job-log" id="job-log"></div></div>';
    await pollJob(jobId, {
      onLog: (job) => {
        const log = $('#job-log');
        if (log) log.innerHTML = job.log.slice(-30).map((l) => `<div><span class="t">${new Date(l.at).toLocaleTimeString('ru-RU')}</span>${esc(l.message)}</div>`).join('');
      },
      onDone: async () => { await loadRuntime(project, build); toast('Сайт перезапущен'); },
    });
  } catch (err) {
    toast(err.message, true);
    await loadRuntime(project, build);
  }
}

function renderBuild(project) {
  const build = project.builds?.[0];
  const aiRun = (project.agentRuns || []).find((r) => r.worktree && ['REVIEW', 'ACCEPTED', 'COMPLETED'].includes(r.status));
  const body = build ? `
    <div class="build-grid">
      <div>
        <div class="toolbar">
          <div class="chip-row"><span class="badge ok">Рабочая папка готова</span><span class="badge">${fmtDate(build.created_at)}</span><span class="badge">sha256 ${esc((build.meta?.artifact_sha256 || '').slice(0, 10))}…</span></div>
          <div class="chip-row"><button class="btn btn-ghost btn-sm" id="review-btn">Проверить соответствие →</button></div>
        </div>
        <div id="runtime-panel"><div class="runtime-panel"><p class="hint">Проверяю локальный runtime…</p></div></div>
        ${aiRun ? `<div class="panel panel-pad" style="margin-bottom:16px"><div class="chip-row"><span class="badge ok">AI-изменения готовы к проверке</span><span class="badge">${esc(aiRun.status)}</span></div><h3 style="margin:8px 0;font-size:1rem">${esc(aiRun.requested_model)} · ${esc(aiRun.requested_effort || 'effort —')}</h3><p class="hint">Source и его runtime не изменены. Preview ветки <code>${esc(aiRun.branch || '')}</code> запускается отдельно; merge/deploy не выполняются.</p><div class="chip-row" style="margin-top:10px"><button class="btn btn-accent btn-sm" id="build-ai-preview">Запустить проект с AI-изменениями</button><a class="btn btn-ghost btn-sm" href="#/p/${esc(project.id)}/ai">Открыть AI-разработчик →</a></div><div id="build-ai-preview-result"></div></div>` : ''}
        <div id="job-panel"></div>
        <div class="panel panel-pad" style="margin-bottom:16px">
          <div class="kicker muted">Рабочая папка</div>
          <p style="font-family:var(--mono);font-size:12px;margin-top:6px;word-break:break-all">${esc(build.workspace_path)}</p>
          <div class="chip-row" style="margin-top:10px">
            <span class="badge">TEMPLATE-LOCK.md</span><span class="badge">HANDOFF.md</span><span class="badge">THIRD-PARTY-LICENSES/</span><span class="badge">screenshots/</span><span class="badge">client-data.example.json</span>
          </div>
        </div>
        <div class="section-head"><h2 style="font-size:24px">Handoff интегратору</h2><button class="btn btn-ghost btn-sm" id="download-handoff">Скачать .md</button></div>
        <div class="doc">${md(build.handoff_md)}</div>
      </div>
      <aside class="panel panel-pad">
        <div class="kicker muted">Состав проекта</div>
        <div class="file-list" style="margin-top:8px">${[
          'site/ — утверждённый исходник и локальная демо-адаптация',
          'site-reference/ — чистый Commerceplate для сверки',
          'docs/template-reference/TEMPLATE-LOCK.md',
          'docs/template-reference/screenshots/',
          'THIRD-PARTY-LICENSES/',
          'HANDOFF.md',
          'PROJECT.json',
        ].map(esc).join('<br>')}</div>
        <p class="hint" style="margin-top:12px">Изменения дизайна за пределами TEMPLATE-LOCK запрещены без нового визуального утверждения.</p>
      </aside>
    </div>` : emptyState('Проект ещё не создан', 'После утверждения шаблона создайте рабочую папку: исходник закреплённой версии, лицензии, TEMPLATE-LOCK, снимки и handoff.', `<a class="btn btn-accent" href="#/p/${esc(project.id)}/lock">К Template Lock</a>`);
  renderShell(project, 'build', body);

  if (!build) return;
  $('#download-handoff')?.addEventListener('click', () => {
    const blob = new Blob([build.handoff_md || ''], { type: 'text/markdown' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'HANDOFF.md';
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $('#review-btn')?.addEventListener('click', () => startReview(project, build.id));
  $('#build-ai-preview')?.addEventListener('click', async () => {
    const result = $('#build-ai-preview-result');
    if (result) result.innerHTML = '<p class="hint">Запускаю preview ветки…</p>';
    try {
      const data = await api(`/api/projects/${project.id}/agent/preview`, { method: 'POST', body: { runId: aiRun.id } });
      await pollJob(data.jobId, {
        onDone: (job) => {
          const url = job.result?.preview?.url;
          if (result && url) result.innerHTML = `<p class="hint">Preview запущен отдельно от source.</p><a class="btn btn-accent btn-sm" href="${esc(url)}" target="_blank" rel="noreferrer">Открыть preview изменений ↗</a> <code>${esc(url)}</code>`;
          else if (result) result.innerHTML = '<p class="runtime-error">Preview не вернул URL.</p>';
        },
      });
    } catch (err) {
      if (result) result.innerHTML = `<p class="runtime-error">${esc(err.message)}</p>`;
    }
  });
  loadRuntime(project, build);
}

/* ---------------- Review ---------------- */
function renderReview(project) {
  const review = project.reviews?.[0];
  const build = project.builds?.[0];
  let body;
  if (!build) {
    body = emptyState('Нет собранного проекта', 'Сначала создайте рабочую основу на утверждённом шаблоне.', `<a class="btn btn-accent" href="#/p/${esc(project.id)}/lock">К Template Lock</a>`);
  } else if (!review) {
    body = `<div class="panel panel-pad" style="max-width:760px">
      <div class="kicker muted">Visual Fidelity Review</div>
      <h2 style="font-size:26px;margin:6px 0 8px">Сверка реализации с утверждённым оригиналом</h2>
      <p class="hint" style="margin-bottom:16px">Студия снимет reference и implemented в реальном браузере на 1440 и 390 px, сравнит структуру шапки, hero, сетки, карточек, типографики и футера. Автотесты не заменяют эту проверку.</p>
      <button class="btn btn-accent" id="run-review">Запустить проверку</button>
      <div id="job-panel"></div>
    </div>`;
  } else {
    const r = review.report || {};
    const cls = review.status || r.status;
    const widths = r.widths || {};
    body = `
      <div class="review-hero">
        <div class="review-status ${esc(cls)}">${esc(cls)}</div>
        <div>
          <div class="kicker muted">Итог визуальной сверки</div>
          <p style="font-size:15px;margin-top:4px">${esc(r.summary || '')}</p>
          <p class="hint" style="margin-top:4px">${fmtDate(review.created_at)} · build ${esc(review.build_id)}</p>
        </div>
        <span style="flex:1"></span>
        <button class="btn btn-ghost btn-sm" id="run-review">Повторить</button>
      </div>
      <div id="job-panel"></div>
      ${Object.entries(widths).map(([w, data]) => `
        <div class="section" style="margin-top:22px">
          <div class="section-head"><h2 style="font-size:22px">${w} px</h2><p class="hint">${esc(data.status)} · tile diff ${data.pixel?.tile_diff_pct ?? '—'}% · height Δ ${data.pixel?.height_delta_pct ?? '—'}%</p></div>
          <div class="review-pair">
            <figure><figcaption>Reference — оригинальный шаблон</figcaption>${data.reference_url ? `<img src="/media/reviews/${esc(build.id)}/reference-home-${w}.png" alt="reference ${w}">` : '<div class="shot-empty">Reference недоступен</div>'}</figure>
            <figure><figcaption>Implemented — тестовая интеграция</figcaption><img src="/media/reviews/${esc(build.id)}/implemented-home-${w}.png" alt="implemented ${w}"></figure>
          </div>
          <div class="table-scroll" style="margin-top:12px"><table class="check-table">
            <thead><tr><th>Метрика</th><th>Reference</th><th>Implemented</th><th>Δ</th><th>Допуск</th><th>Статус</th></tr></thead>
            <tbody>${(data.checks || []).map((c) => `<tr class="${c.deviation ? 'is-bad' : ''}"><td>${esc(c.metric)}</td><td>${esc(c.reference ?? '—')} ${esc(c.unit || '')}</td><td>${esc(c.implemented ?? '—')} ${esc(c.unit || '')}</td><td>${c.delta_pct != null ? `${c.delta_pct}%` : '—'}</td><td>${c.tolerance_pct != null ? `${c.tolerance_pct}%` : '—'}</td><td>${c.deviation ? '<span class="badge err">DEV</span>' : '<span class="badge ok">OK</span>'}</td></tr>`).join('')}</tbody>
          </table></div>
        </div>`).join('')}
      <p class="hint" style="margin-top:16px">MATCH означает сохранение композиционной системы, а не пиксельное совпадение клиентских текстов и фотографий.</p>
    `;
  }
  renderShell(project, 'review', body);
  $('#run-review')?.addEventListener('click', () => startReview(project, build?.id));
}

async function startReview(project, buildId) {
  const panel = $('#job-panel');
  if (panel) panel.innerHTML = '<div class="job-panel"><div class="job-head"><strong>Сравниваю реальные браузерные снимки…</strong><span class="badge">running</span></div><div class="job-log" id="job-log"></div><div class="progress-bar"><i></i></div></div>';
  try {
    const { jobId } = await api(`/api/projects/${project.id}/review`, { method: 'POST', body: { buildId } });
    await pollJob(jobId, {
      onLog: (job) => {
        const log = $('#job-log');
        if (log) log.innerHTML = job.log.slice(-40).map((l) => `<div><span class="t">${new Date(l.at).toLocaleTimeString('ru-RU')}</span>${esc(l.message)}</div>`).join('');
      },
      onDone: async () => {
        await refreshProject(project.id);
        toast('Visual Fidelity Review завершён');
        renderReview(S.project);
      },
    });
  } catch (err) { toast(err.message, true); }
}

/* ---------------- Jobs / data ---------------- */
async function pollJob(jobId, { onLog, onDone } = {}) {
  for (;;) {
    const { job } = await api(`/api/jobs/${jobId}`);
    onLog?.(job);
    if (job.status === 'done') { await onDone?.(job); return job; }
    if (job.status === 'error') throw new Error(job.error || 'Задача завершилась ошибкой');
    await new Promise((r) => setTimeout(r, 1200));
  }
}

/* ---------------- Project memory, tasks, AI developer ---------------- */
const TASK_STATUS = {
  NEW: ['Новая', 'warn'], PLANNED: ['План готов', 'accent'], APPROVED: ['План утверждён', 'accent'],
  IN_PROGRESS: ['В работе', 'warn'], REVIEW: ['На проверке', 'ok'], ACCEPTED: ['Одобрено, ожидает интеграции', 'warn'],
  COMPLETED: ['Интегрировано', 'ok'], RELEASED: ['Выпущена', 'ok'], CLOSED: ['Закрыта', ''],
};

function taskBadge(status) {
  const [label, kind] = TASK_STATUS[status] || [status || '—', ''];
  return `<span class="badge ${kind}">${esc(label)}</span>`;
}

/* ---------------- Task composer: voice + screenshot attachments ---------------- */
const MAX_TASK_ATTACHMENTS = 10;
const MAX_TASK_ATTACHMENT_BYTES = 10 * 1024 * 1024;
let activeVoice = null;

function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} Б`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} КБ`;
  return `${(n / 1024 / 1024).toFixed(1)} МБ`;
}

function attachmentUrl(projectId, taskId, attachmentId) {
  return `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/attachments/${encodeURIComponent(attachmentId)}`;
}

function sortedTaskAttachments(task) {
  return [...(task?.attachments || [])].sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
}

function attachmentCardsHtml(projectId, task) {
  return sortedTaskAttachments(task).map((a, index) => `<article class="attachment-card" data-attachment-id="${esc(a.id)}">
    <a class="attachment-thumb" href="${esc(attachmentUrl(projectId, task.id, a.id))}" target="_blank" rel="noreferrer" title="Открыть скриншот">
      <img src="${esc(attachmentUrl(projectId, task.id, a.id))}" alt="Скриншот №${index + 1}" loading="lazy">
    </a>
    <div class="attachment-card-body">
      <div class="attachment-meta"><strong>№${index + 1} · ${esc(a.name)}</strong><span>${fmtBytes(a.size)} · ${esc(a.mime)}</span></div>
      <label class="attachment-comment-label">Что здесь не так?<textarea class="textarea attachment-comment" data-att-comment placeholder="Коротко опишите замечание к этому снимку">${esc(a.comment || '')}</textarea></label>
      <div class="chip-row attachment-actions"><span class="hint" data-att-comment-status></span><button type="button" class="btn btn-ghost btn-sm" data-att-delete="${esc(a.id)}">Удалить</button></div>
    </div>
  </article>`).join('');
}

function taskComposerHtml(task, project, { textareaId, allowAttachments = true } = {}) {
  const taskId = task?.id || '';
  const attachmentCount = task ? sortedTaskAttachments(task).length : 0;
  return `<div class="task-composer" data-composer data-task-id="${esc(taskId)}" data-textarea-id="${esc(textareaId || '')}">
    <div class="composer-toolbar">
      <button type="button" class="btn btn-ghost btn-sm voice-btn" data-voice-toggle data-voice-target="${esc(textareaId || '')}" aria-label="Надиктовать описание по-русски">🎙 Надиктовать</button>
      ${allowAttachments && task ? `<label class="btn btn-ghost btn-sm attachment-picker">📎 Скриншоты <span class="badge" data-att-count>${attachmentCount}</span><input type="file" data-att-file accept="image/png,image/jpeg,image/webp" multiple></label>` : `<span class="btn btn-ghost btn-sm composer-disabled" title="Сначала сохраните задачу">📎 Скриншоты <span class="badge">0</span></span>`}
      ${task ? '<button type="button" class="btn btn-ghost btn-sm" data-save-draft>Сохранить черновик</button>' : ''}
      <span class="composer-status" data-composer-status role="status" aria-live="polite"></span>
    </div>
    <p class="hint composer-hint">Chrome распознаёт речь через сервис браузера; Studio не сохраняет аудио. Если браузерный API недоступен, используйте системную диктовку macOS (Настройки → Клавиатура → Диктовка, затем Control дважды в поле).</p>
    <div class="attachment-dropzone" data-dropzone ${task ? '' : 'aria-disabled="true"'}>Перетащите PNG, JPEG или WebP сюда · Cmd+V в поле описания</div>
    <div class="runtime-error composer-error" data-composer-error hidden></div>
    ${task ? `<div class="attachment-list" data-attachment-list>${attachmentCardsHtml(project.id, task)}</div>` : ''}
  </div>`;
}

function voiceErrorMessage(code) {
  return ({
    'not-allowed': 'Доступ к микрофону запрещён. Разрешите микрофон для Chrome в Настройках macOS и в адресной строке.',
    'service-not-allowed': 'Chrome не разрешил распознавание речи. Проверьте разрешение микрофона и доступ к сервису распознавания.',
    'audio-capture': 'Микрофон не найден или занят другим приложением.',
    'network': 'Нет связи с сервисом распознавания Chrome. Проверьте интернет или используйте системную диктовку macOS.',
    'no-speech': 'Речь не распознана. Попробуйте снова, ближе к микрофону.',
    'language-not-supported': 'Русский язык распознавания недоступен в этом браузере.',
    'aborted': '',
  })[code] || `Ошибка распознавания речи${code ? `: ${code}` : ''}.`;
}

function stopActiveVoice({ quiet = true } = {}) {
  if (!activeVoice) return;
  const state = activeVoice;
  activeVoice = null;
  state.active = false;
  state.stoppedByUser = true;
  try { state.recognition.stop(); } catch { /* already stopped */ }
  state.button?.classList.remove('is-recording');
  if (state.button) state.button.textContent = '🎙 Надиктовать';
  if (state.status) {
    state.status.className = quiet ? 'composer-status' : 'composer-status is-ok';
    state.status.textContent = quiet ? '' : 'Запись остановлена. Проверьте текст.';
  }
}

function appendVoiceTranscript(textarea, text) {
  const chunk = String(text || '').trim();
  if (!chunk) return;
  const existing = textarea.value;
  const separator = !existing ? '' : (/\s$/.test(existing) ? '' : ' ');
  textarea.value = existing + separator + chunk;
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
}

function bindVoiceButton(button, textarea) {
  if (!button || !textarea) return;
  const status = button.closest('[data-composer]')?.querySelector('[data-composer-status]') || null;
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  button.title = Speech
    ? 'Надиктовать по-русски через Chrome'
    : 'Браузерный SpeechRecognition недоступен. Используйте системную диктовку macOS.';
  button.addEventListener('click', () => {
    if (activeVoice?.button === button) {
      stopActiveVoice({ quiet: false });
      return;
    }
    if (!Speech) {
      if (status) {
        status.className = 'composer-status is-error';
        status.textContent = 'SpeechRecognition недоступен. Используйте системную диктовку macOS: Настройки → Клавиатура → Диктовка, затем Control дважды в поле.';
      } else toast('SpeechRecognition недоступен в этом браузере', true);
      return;
    }
    stopActiveVoice();
    const recognition = new Speech();
    const state = { recognition, button, status, textarea, active: true, error: '', finalSeen: new Set(), hadFinal: false, stoppedByUser: false };
    activeVoice = state;
    recognition.lang = 'ru-RU';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    button.classList.add('is-recording');
    button.textContent = 'Запись…';
    if (status) {
      status.className = 'composer-status';
      status.textContent = 'Запрос микрофона…';
    }
    recognition.onstart = () => {
      button.textContent = 'Слушаю… · Остановить';
      button.classList.add('is-recording');
      if (status) status.textContent = 'Слушаю… Говорите по-русски.';
    };
    recognition.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const transcript = result?.[0]?.transcript || '';
        if (result?.isFinal) {
          const key = `${i}:${transcript}`;
          if (!state.finalSeen.has(key)) {
            state.finalSeen.add(key);
            appendVoiceTranscript(textarea, transcript);
            state.hadFinal = true;
          }
        } else {
          interim += transcript;
        }
      }
      if (status) status.textContent = interim.trim() ? `Слушаю: ${interim.trim().slice(0, 160)}…` : 'Слушаю…';
    };
    recognition.onerror = (event) => {
      const message = voiceErrorMessage(event?.error);
      state.error = message || '';
      if (message && status) {
        status.className = 'composer-status is-error';
        status.textContent = message;
      }
    };
    recognition.onend = () => {
      const wasActive = activeVoice === state;
      if (wasActive) activeVoice = null;
      button.classList.remove('is-recording');
      button.textContent = '🎙 Надиктовать';
      if (status && (wasActive || state.stoppedByUser)) {
        if (state.error) {
          status.className = 'composer-status is-error';
          status.textContent = state.error;
        } else if (state.hadFinal) {
          status.className = 'composer-status is-ok';
          status.textContent = 'Диктовка добавлена в текст. Проверьте и сохраните черновик.';
        } else if (!state.stoppedByUser) {
          status.className = 'composer-status is-error';
          status.textContent = 'Запись остановлена, но речь не распознана. Текст не изменён.';
        } else {
          status.className = 'composer-status';
          status.textContent = 'Запись остановлена. Текст не изменён.';
        }
      }
    };
    try { recognition.start(); } catch (err) {
      state.error = `Не удалось запустить микрофон: ${err.message}`;
      activeVoice = null;
      button.classList.remove('is-recording');
      button.textContent = '🎙 Надиктовать';
      if (status) {
        status.className = 'composer-status is-error';
        status.textContent = state.error;
      }
    }
  });
}

function setComposerError(composer, message = '') {
  const el = composer?.querySelector('[data-composer-error]');
  if (!el) return;
  el.textContent = message;
  el.hidden = !message;
}

function replaceTaskInMemory(projectId, task) {
  const replace = (arr) => arr?.map((item) => item.id === task.id ? task : item);
  if (S.project) S.project.tasks = replace(S.project.tasks) || S.project.tasks;
  S.agent.tasks = replace(S.agent.tasks) || S.agent.tasks;
  if (!Object.prototype.hasOwnProperty.call(S.agent.drafts, task.id)) S.agent.drafts[task.id] = task.description;
  return task;
}

function updateComposerAttachments(project, task, composer, onTaskUpdated = null) {
  if (!composer) return;
  const list = composer.querySelector('[data-attachment-list]');
  if (list) list.innerHTML = attachmentCardsHtml(project.id, task);
  const count = composer.querySelector('[data-att-count]');
  if (count) count.textContent = sortedTaskAttachments(task).length;
  bindAttachmentCardActions(project, task, composer, onTaskUpdated);
}

function bindAttachmentCardActions(project, task, composer, onTaskUpdated = null) {
  if (!composer) return;
  composer.querySelectorAll('[data-att-delete]').forEach((button) => {
    if (button.dataset.bound === '1') return;
    button.dataset.bound = '1';
    button.addEventListener('click', async () => {
      if (!window.confirm('Удалить этот скриншот из задачи?')) return;
      setComposerError(composer, '');
      try {
        const data = await api(`/api/projects/${project.id}/tasks/${task.id}/attachments/${button.dataset.attDelete}`, { method: 'DELETE' });
        task = replaceTaskInMemory(project.id, data.task);
        updateComposerAttachments(project, task, composer, onTaskUpdated);
        onTaskUpdated?.(task);
        toast('Скриншот удалён');
      } catch (err) { setComposerError(composer, err.message); }
    });
  });
  composer.querySelectorAll('[data-att-comment]').forEach((input) => {
    if (input.dataset.bound === '1') return;
    input.dataset.bound = '1';
    input.addEventListener('change', async () => {
      const card = input.closest('[data-attachment-id]');
      const status = card?.querySelector('[data-att-comment-status]');
      try {
        const data = await api(`/api/projects/${project.id}/tasks/${task.id}/attachments/${card.dataset.attachmentId}`, { method: 'PATCH', body: { comment: input.value } });
        task = replaceTaskInMemory(project.id, data.task);
        if (status) status.textContent = 'Подпись сохранена';
      } catch (err) {
        if (status) status.textContent = err.message;
        setComposerError(composer, err.message);
      }
    });
  });
}

async function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const data = String(reader.result || '');
      const comma = data.indexOf(',');
      resolve(comma >= 0 ? data.slice(comma + 1) : data);
    };
    reader.onerror = () => reject(reader.error || new Error('Не удалось прочитать файл'));
    reader.readAsDataURL(file);
  });
}

function isImageFile(file) {
  return /^image\//i.test(file?.type || '') || /\.(png|jpe?g|webp)$/i.test(file?.name || '');
}

function clipboardImageFiles(event) {
  const data = event.clipboardData;
  if (!data) return [];
  const direct = [...(data.files || [])].filter(isImageFile);
  if (direct.length) return direct;
  return [...(data.items || [])]
    .filter((item) => item.kind === 'file' && (/^image\//i.test(item.type || '') || !item.type))
    .map((item) => item.getAsFile())
    .filter((file) => file && isImageFile(file));
}

async function uploadScreenshotFiles(project, task, composer, files) {
  const list = [...files || []];
  if (!list.length) return task;
  if (!task) { setComposerError(composer, 'Сначала сохраните задачу, затем прикрепите скриншоты.'); return task; }
  const currentCount = sortedTaskAttachments(task).length;
  if (currentCount + list.length > MAX_TASK_ATTACHMENTS) {
    setComposerError(composer, `Можно прикрепить не больше ${MAX_TASK_ATTACHMENTS} снимков к одной задаче.`);
    return task;
  }
  setComposerError(composer, '');
  const status = composer.querySelector('[data-composer-status]');
  let uploaded = 0;
  for (const [index, file] of list.entries()) {
    const type = String(file.type || '').toLowerCase();
    if (type === 'image/heic' || type === 'image/heif' || /\.(heic|heif|avif)$/i.test(file.name)) {
      setComposerError(composer, `${file.name}: HEIC/HEIF/AVIF пока не поддерживается. Сохраните как PNG, JPEG или WebP.`);
      continue;
    }
    if (file.size > MAX_TASK_ATTACHMENT_BYTES) {
      setComposerError(composer, `${file.name}: файл больше 10 МиБ.`);
      continue;
    }
    if (status) status.textContent = `Загружаю ${index + 1}/${list.length}: ${file.name}…`;
    try {
      const dataBase64 = await fileToBase64(file);
      const data = await api(`/api/projects/${project.id}/tasks/${task.id}/attachments`, { method: 'POST', body: {
        fileName: file.name, mimeType: file.type || '', dataBase64, comment: '',
      } });
      task = replaceTaskInMemory(project.id, data.task);
      updateComposerAttachments(project, task, composer);
      uploaded += 1;
    } catch (err) {
      setComposerError(composer, `${file.name}: ${err.message}`);
    }
  }
  if (status) {
    status.className = 'composer-status';
    status.textContent = uploaded ? `Загружено снимков: ${uploaded}. Нажмите «Сохранить черновик», чтобы сохранить подписи.` : '';
  }
  return task;
}

function bindTaskComposer(project, task, composer, { textareaId, onTaskUpdated } = {}) {
  if (!composer) return;
  let currentTask = task;
  const textarea = textareaId ? document.getElementById(textareaId) : null;
  const voiceButton = composer.querySelector('[data-voice-toggle]');
  bindVoiceButton(voiceButton, textarea);
  const fileInput = composer.querySelector('[data-att-file]');
  const dropzone = composer.querySelector('[data-dropzone]');
  const saveButton = composer.querySelector('[data-save-draft]');
  const update = (updated) => {
    currentTask = replaceTaskInMemory(project.id, updated);
    onTaskUpdated?.(currentTask);
    return currentTask;
  };
  const pasteRoot = composer.closest('.task-card, #agent-root') || composer;
  pasteRoot.addEventListener('paste', (event) => {
    const files = clipboardImageFiles(event);
    if (!files.length) return;
    if (!currentTask) return;
    event.preventDefault();
    uploadScreenshotFiles(project, currentTask, composer, files).then(update);
  });
  fileInput?.addEventListener('change', async () => {
    const files = [...(fileInput.files || [])];
    fileInput.value = '';
    const updated = await uploadScreenshotFiles(project, currentTask, composer, files);
    if (updated && updated !== currentTask) update(updated);
  });
  if (dropzone) {
    for (const eventName of ['dragenter', 'dragover']) {
      dropzone.addEventListener(eventName, (event) => { event.preventDefault(); dropzone.classList.add('is-over'); });
    }
    for (const eventName of ['dragleave', 'drop']) {
      dropzone.addEventListener(eventName, (event) => {
        event.preventDefault();
        if (eventName === 'drop') {
          const files = [...(event.dataTransfer?.files || [])].filter(isImageFile);
          if (files.length) uploadScreenshotFiles(project, currentTask, composer, files).then(update);
        }
        dropzone.classList.remove('is-over');
      });
    }
  }
  saveButton?.addEventListener('click', async () => {
    if (!textarea || !currentTask) return;
    setComposerError(composer, '');
    const status = composer.querySelector('[data-composer-status]');
    try {
      const data = await api(`/api/projects/${project.id}/tasks/${currentTask.id}`, { method: 'PATCH', body: { description: textarea.value } });
      S.agent.drafts[currentTask.id] = textarea.value;
      update(data.task);
      if (status) {
        status.className = 'composer-status is-ok';
        status.textContent = `Черновик сохранён в ${new Date().toLocaleTimeString('ru-RU')}. AI не запускался.`;
      }
      toast('Черновик сохранён без запуска AI');
    } catch (err) {
      setComposerError(composer, err.message);
      if (status) { status.className = 'composer-status is-error'; status.textContent = err.message; }
    }
  });
  bindAttachmentCardActions(project, currentTask, composer, onTaskUpdated);
}


function repoLine(repo) {
  if (!repo) return '<span class="badge warn">Репозиторий не привязан</span>';
  return `<span class="badge ok">${esc(repo.branch || 'branch')}</span><span class="badge">${esc((repo.head_sha || '').slice(0, 10))}…</span>${repo.status === 'linked_dirty' ? '<span class="badge warn">есть незакоммиченные изменения</span>' : ''}`;
}

async function refreshProjectData(project) {
  const { project: fresh } = await api(`/api/projects/${project.id}`);
  S.project = fresh;
  S.projects = S.projects.map((p) => p.id === fresh.id ? { ...p, status: fresh.status, candidate_count: fresh.candidates.length } : p);
  renderNav();
  return fresh;
}

/* ---------------- Memory ---------------- */
function renderMemory(project) {
  const body = `<div id="memory-content"><div class="panel panel-pad"><div class="spinner"></div><p class="hint">Читаю Git-память проекта…</p></div></div>`;
  renderShell(project, 'memory', body);
  loadMemoryPage(project);
}

async function loadMemoryPage(project) {
  const root = $('#memory-content');
  if (!root) return;
  try {
    const data = await api(`/api/projects/${esc(project.id)}/memory`);
    S.memory = data.memory;
    root.innerHTML = memoryHtml(project, data);
    bindMemoryPage(project);
  } catch (err) {
    root.innerHTML = `<div class="panel panel-pad"><p class="runtime-error">${esc(err.message)}</p><button class="btn btn-ghost btn-sm" id="memory-retry">Повторить</button></div>`;
    $('#memory-retry')?.addEventListener('click', () => loadMemoryPage(project));
  }
}

function memoryHtml(project, data) {
  const repo = data.repo;
  if (!repo?.repo_path) {
    return `<div class="memory-layout">
      <section class="panel panel-pad">
        <div class="kicker">Паспорт сайта</div>
        <h2 class="memory-title">Привяжите source repository</h2>
        <p class="hint">Память проекта хранится в Git-репозитории сайта: решения владельца, текущее состояние, changelog, релизы, известные проблемы и handoff. SQLite остаётся индексом для интерфейса и истории запусков.</p>
        <form id="bind-repo-form" class="form-stack">
          <label>Абсолютный путь к корню Git-репозитория<input class="input" name="repoPath" placeholder="/Users/oleg/Developer/my-site" required></label>
          <p class="hint">Для теста используйте отдельный репозиторий. Кнопка не меняет KTM и не делает push/merge/deploy.</p>
          <button class="btn btn-accent" type="submit">Привязать репозиторий</button>
        </form>
      </section>
      <aside class="panel panel-pad">
        <div class="kicker muted">Что будет создано</div>
        <div class="file-list">AGENTS.md<br>docs/project-memory/PROJECT.md<br>…/CURRENT_STATE.md<br>…/DECISIONS.md<br>…/CHANGELOG.md<br>…/RELEASES.md<br>…/KNOWN_ISSUES.md<br>…/HANDOFF.md</div>
        <p class="hint" style="margin-top:12px">Существующие файлы не перезаписываются. Инициализация памяти — отдельное действие.</p>
      </aside>
    </div>`;
  }
  const memory = data.memory;
  if (!memory || memory.error) {
    return `<div class="panel panel-pad"><p class="runtime-error">${esc(memory?.error || 'Не удалось прочитать память проекта')}</p><button class="btn btn-ghost" id="memory-refresh">Проверить снова</button></div>`;
  }
  const files = memory.files || {};
  const fileBlocks = ['PROJECT.md', 'CURRENT_STATE.md', 'DECISIONS.md', 'CHANGELOG.md', 'RELEASES.md', 'KNOWN_ISSUES.md', 'HANDOFF.md', 'AGENTS.md', 'TEMPLATE-LOCK.md']
    .map((name) => {
      const f = files[name];
      if (!f) return '';
      return `<details class="memory-file" ${name === 'PROJECT.md' ? 'open' : ''}><summary>${esc(name)}${f.exists ? '' : ' · отсутствует'}<span class="memory-file-state">${f.exists ? (f.content ? `${f.content.length} симв.` : 'пусто') : 'не создан'}</span></summary><pre>${esc(f.content || 'Файл отсутствует. Нажмите «Создать память проекта».')}</pre></details>`;
    }).join('');
  return `<div class="memory-layout">
    <section class="panel panel-pad">
      <div class="toolbar"><div><div class="kicker">Паспорт сайта</div><h2 class="memory-title">${esc(project.name)}</h2><div class="chip-row">${repoLine(repo)}</div></div><div class="chip-row"><button class="btn btn-ghost btn-sm" id="memory-refresh">Обновить HEAD</button><button class="btn btn-accent btn-sm" id="memory-init">${repo.memory_initialized_at ? 'Проверить память' : 'Создать память проекта'}</button></div></div>
      <p class="hint" style="margin-top:12px">${esc(repo.repo_path)}${repo.remote_url ? ` · ${esc(repo.remote_url)}` : ''}</p>
      <p class="hint">Git HEAD: <code>${esc(repo.head_sha || '—')}</code> · memory hash: <code>${esc((memory.sha256 || '').slice(0, 12))}…</code> · ${memory.initialized ? 'память найдена' : 'память ещё не создана'}</p>
      ${project.lock ? '<p class="hint">Template Lock привязан к текущему проекту; это защищённый визуальный контракт.</p>' : ''}
      ${fileBlocks}
    </section>
    <aside class="panel panel-pad">
      <div class="kicker muted">Как это работает</div>
      <p class="hint">Перед планированием AI получает HEAD, состояние worktree, Template Lock и файлы памяти. После выполнения задача оставляет подтверждённый changelog и handoff в Git.</p>
      <div class="memory-stat"><strong>${project.tasks?.length || 0}</strong><span>задач</span></div>
      <div class="memory-stat"><strong>${project.agentRuns?.length || 0}</strong><span>AI-запусков</span></div>
      <div class="memory-stat"><strong>${project.releases?.length || 0}</strong><span>релизов</span></div>
      <form id="permissions-form" class="form-stack" style="margin-top:16px">
        <div class="kicker muted">Разрешения этого проекта</div>
        <p class="hint">Разрешённый repo: <code>${esc(repo.repo_path)}</code>. AI пишет только в execution worktree; интеграция в source — отдельное действие владельца.</p>
        <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="allow_production" ${project.permissions?.allow_production ? 'checked' : ''}> Разрешить production-политику</label>
        <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="allow_deploy" ${project.permissions?.allow_deploy ? 'checked' : ''}> Разрешить deploy-политику</label>
        <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="allow_other_repos" ${project.permissions?.allow_other_repos ? 'checked' : ''}> Разрешить другие репозитории</label>
        <p class="hint">По умолчанию другие репозитории, production и deploy запрещены. Эти флаги меняют политику контекста; автоматических deploy/merge нет.</p>
        <button class="btn btn-ghost btn-sm" type="submit">Сохранить разрешения</button>
      </form>
      <div class="chip-row" style="margin-top:12px"><a class="btn btn-ghost btn-sm" href="#/p/${esc(project.id)}/tasks">Задачи →</a><a class="btn btn-ghost btn-sm" href="#/p/${esc(project.id)}/ai">AI-разработчик →</a></div>
    </aside>
  </div>`;
}

function bindMemoryPage(project) {
  $('#bind-repo-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const repoPath = e.target.repoPath.value.trim();
    try {
      await api(`/api/projects/${project.id}/repo`, { method: 'POST', body: { repoPath } });
      toast('Репозиторий привязан');
      await refreshProjectData(project);
      loadMemoryPage(project);
    } catch (err) { toast(err.message, true); }
  });
  $('#memory-refresh')?.addEventListener('click', async () => {
    try {
      const { project: fresh } = await api(`/api/projects/${project.id}`);
      S.project = fresh;
      loadMemoryPage(project);
    } catch (err) { toast(err.message, true); }
  });
  $('#memory-init')?.addEventListener('click', async () => {
    try {
      const data = await api(`/api/projects/${project.id}/memory/init`, { method: 'POST' });
      toast('Память проекта создана и зафиксирована в Git');
      S.memory = data.memory;
      loadMemoryPage(project);
    } catch (err) { toast(err.message, true); }
  });
  $('#permissions-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    try {
      const data = await api(`/api/projects/${project.id}/permissions`, { method: 'PATCH', body: {
        allow_production: form.allow_production.checked,
        allow_deploy: form.allow_deploy.checked,
        allow_other_repos: form.allow_other_repos.checked,
      } });
      S.project = data.project;
      toast('Разрешения проекта сохранены');
      loadMemoryPage(S.project);
    } catch (err) { toast(err.message, true); }
  });
}

/* ---------------- Tasks ---------------- */
function renderTasks(project) {
  const tasks = project.tasks || [];
  const body = `<div class="task-layout">
    <section class="panel panel-pad">
      <div class="toolbar"><div><div class="kicker">Задачи проекта</div><h2 class="memory-title">Улучшения после запуска</h2><p class="hint">Опишите задачу обычным языком. План и изменение кода требуют отдельного утверждения.</p></div></div>
      <form id="task-create-form" class="form-stack">
        <label>Название<input class="input" name="title" placeholder="Например: поправить отступ в мобильном меню"></label>
        <label>Описание<textarea class="textarea" name="description" id="task-create-description" required placeholder="Что нужно изменить и что должно остаться без изменений"></textarea></label>
        ${taskComposerHtml(null, project, { textareaId: 'task-create-description', allowAttachments: false })}
        <div class="form-row"><label>Тип<select class="input" name="type"><option value="improvement">Доработка</option><option value="integration">Интеграция</option><option value="review">Проверка</option></select></label><label>Приоритет<select class="input" name="priority"><option value="normal">Обычный</option><option value="high">Высокий</option><option value="low">Низкий</option></select></label></div>
        <div class="form-actions"><span class="hint">Создание задачи не запускает AI.</span><button class="btn btn-accent" type="submit">Создать задачу</button></div>
      </form>
      <div class="task-list" style="margin-top:22px">${tasks.length ? tasks.map(taskHtml).join('') : '<div class="empty-state compact"><h3>Задач пока нет</h3><p>Создайте первую задачу улучшения.</p></div>'}</div>
    </section>
    <aside class="panel panel-pad">
      <div class="kicker muted">Поток</div>
      <p class="hint">NEW → PLANNED → APPROVED → IN_PROGRESS → REVIEW → ACCEPTED → COMPLETED (source) → RELEASED (публикация). Одобрение не меняет source; интеграция и публикация — отдельные действия.</p>
      <p class="hint">После плана владелец утверждает его на вкладке «AI-разработчик». Изменения выполняются в отдельной Git-ветке.</p>
      <a class="btn btn-ghost btn-block" href="#/p/${esc(project.id)}/ai">Открыть AI-разработчик →</a>
    </aside>
  </div>`;
  renderShell(project, 'tasks', body);
  bindTaskComposer(project, null, document.querySelector('#task-create-form [data-composer]'), { textareaId: 'task-create-description' });
  (project.tasks || []).forEach((task) => {
    const composer = document.querySelector(`[data-composer][data-task-id="${task.id}"]`);
    bindTaskComposer(project, task, composer, {
      textareaId: `task-edit-${task.id}`,
      onTaskUpdated: (updated) => {
        const card = document.querySelector(`.task-card[data-task-id="${task.id}"]`);
        const description = card?.querySelector('.task-description');
        if (description) description.textContent = updated.description;
      },
    });
  });
  $('#task-create-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    try {
      await api(`/api/projects/${project.id}/tasks`, { method: 'POST', body: {
        title: form.title.value.trim(), description: form.description.value.trim(),
        type: form.type.value, priority: form.priority.value,
      } });
      toast('Задача создана');
      const fresh = await refreshProjectData(project);
      renderTasks(fresh);
    } catch (err) { toast(err.message, true); }
  });
  document.querySelectorAll('[data-task-approve]').forEach((b) => b.addEventListener('click', async () => {
    try {
      await api(`/api/projects/${project.id}/tasks/${b.dataset.taskApprove}`, { method: 'PATCH', body: { status: 'APPROVED' } });
      toast('План утверждён');
      const fresh = await refreshProjectData(project);
      renderTasks(fresh);
    } catch (err) { toast(err.message, true); }
  }));
  document.querySelectorAll('[data-task-accept]').forEach((b) => b.addEventListener('click', async () => {
    try {
      await api(`/api/projects/${project.id}/tasks/${b.dataset.taskAccept}`, { method: 'PATCH', body: { status: 'ACCEPTED' } });
      toast('Работа одобрена; код ожидает отдельной интеграции');
      const fresh = await refreshProjectData(project);
      renderTasks(fresh);
    } catch (err) { toast(err.message, true); }
  }));
  document.querySelectorAll('[data-task-apply]').forEach((b) => b.addEventListener('click', async () => {
    if (!window.confirm('Применить одобренный worktree в исходный проект? Это создаст отдельный commit в source; push/deploy не выполняются.')) return;
    try {
      const data = await api(`/api/projects/${project.id}/tasks/${b.dataset.taskApply}/apply`, { method: 'POST' });
      toast(data.memoryWarning || 'Код интегрирован в исходный проект', Boolean(data.memoryWarning));
      const fresh = await refreshProjectData(project);
      renderTasks(fresh);
    } catch (err) { toast(err.message, true); }
  }));
  document.querySelectorAll('[data-task-revise]').forEach((b) => b.addEventListener('click', async () => {
    const task = (project.tasks || []).find((t) => t.id === b.dataset.taskRevise);
    const note = window.prompt('Что вернуть на доработку?');
    if (note === null) return;
    try {
      await api(`/api/projects/${project.id}/tasks/${b.dataset.taskRevise}`, { method: 'PATCH', body: {
        status: 'APPROVED', ...(note.trim() && task ? { description: `${task.description}\n\nВозврат на доработку: ${note.trim()}` } : {}),
      } });
      toast('Задача возвращена на доработку');
      const fresh = await refreshProjectData(project);
      renderTasks(fresh);
    } catch (err) { toast(err.message, true); }
  }));
  document.querySelectorAll('[data-task-ai]').forEach((b) => b.addEventListener('click', () => {
    location.hash = `#/p/${project.id}/ai?task=${encodeURIComponent(b.dataset.taskAi)}`;
  }));
}

function taskHtml(t) {
  const run = (S.project?.agentRuns || []).find((r) => r.id === t.agent_run_id);
  const project = S.project;
  const attachmentCount = sortedTaskAttachments(t).length;
  return `<article class="task-card" data-task-id="${esc(t.id)}">
    <div class="task-card-head"><div><div class="chip-row">${taskBadge(t.status)}<span class="badge">${esc(t.type)}</span><span class="badge">${esc(t.priority)}</span>${attachmentCount ? `<span class="badge">📎 ${attachmentCount}</span>` : ''}</div><h3>${esc(t.title)}</h3></div><span class="hint">${fmtDate(t.created_at)}</span></div>
    <p class="task-description">${esc(t.description)}</p>
    <details class="task-editor" ${t.status === 'NEW' ? 'open' : ''}>
      <summary>Замечания, диктовка и скриншоты</summary>
      <label class="task-edit-label">Описание задачи<textarea class="textarea" id="task-edit-${esc(t.id)}">${esc(t.description)}</textarea></label>
      ${taskComposerHtml(t, project, { textareaId: `task-edit-${t.id}` })}
    </details>
    ${t.plan_md ? `<details class="task-plan"><summary>План</summary><pre>${esc(t.plan_md)}</pre></details>` : ''}
    ${t.changed_files?.length ? `<div class="chip-row">${t.changed_files.map((f) => `<span class="badge">${esc(f.path || f)}</span>`).join('')}</div>` : ''}
    ${t.branch ? `<p class="hint">Ветка: <code>${esc(t.branch)}</code>${run?.commit_sha ? ` · commit ${esc(run.commit_sha.slice(0, 12))}` : ''}</p>` : ''}
    <div class="chip-row task-actions">
      <button class="btn btn-ghost btn-sm" data-task-ai="${esc(t.id)}">Открыть в AI →</button>
      ${t.status === 'PLANNED' ? `<button class="btn btn-accent btn-sm" data-task-approve="${esc(t.id)}">Утвердить план</button>` : ''}
      ${t.status === 'REVIEW' ? `<button class="btn btn-ghost btn-sm" data-task-revise="${esc(t.id)}">Вернуть на доработку</button><button class="btn btn-accent btn-sm" data-task-accept="${esc(t.id)}">Одобрить работу</button>` : ''}
      ${t.status === 'ACCEPTED' ? `<button class="btn btn-accent btn-sm" data-task-apply="${esc(t.id)}">Применить в исходный проект</button>` : ''}
      ${t.status === 'COMPLETED' && t.applied_sha ? `<span class="badge ok">applied ${esc(t.applied_sha.slice(0, 10))}</span>` : ''}
    </div>
  </article>`;
}

/* ---------------- AI developer ---------------- */
function renderAgent(project) {
  stopActiveVoice();
  const body = `<div id="agent-root"><div class="panel panel-pad"><div class="spinner"></div><p class="hint">Проверяю локальные AI-исполнители и доступные модели…</p></div></div>`;
  renderShell(project, 'ai', body);
  loadAgentPage(project);
}

function shortRunnerVersion(version) {
  const parts = String(version || '').split(' · ');
  return parts.slice(0, 2).join(' · ').slice(0, 64);
}
function runnerHtml(r) {
  const connected = r.connected;
  const usable = connected && r.adapter_ready !== false;
  return `<article class="runner-card ${usable ? 'runner-ready' : ''}">
    <div class="task-card-head"><div><div class="chip-row"><span class="badge ${usable ? 'ok' : 'err'}">${usable ? 'Подключён' : 'Не подключён'}</span>${r.adapter_ready === false ? '<span class="badge warn">адаптер не реализован</span>' : ''}</div><h3>${esc(r.label)}</h3></div><span class="hint runner-version" title="${esc(r.version || '')}">${esc(shortRunnerVersion(r.version) || '—')}</span></div>
    <p class="hint">${esc(r.auth || r.error || '')}</p>
    ${r.models?.length ? `<p class="hint">${r.models.length} модел${r.models.length === 1 ? 'ь' : 'и'} из реального каталога ${esc(r.provider)}</p>` : ''}
  </article>`;
}

function agentModelOptions(models, selected) {
  return models.map((m) => `<option value="${esc(m.id)}" ${m.id === selected ? 'selected' : ''}>${esc(m.label)} · ${esc(m.id)}${m.supports_vision ? ' · vision' : ' · без vision'}</option>`).join('');
}

function agentEffortOptions(model, selected) {
  const efforts = model?.efforts || [];
  if (!efforts.length) return '<option value="">Не поддерживается</option>';
  return efforts.map((e) => `<option value="${esc(e)}" ${e === selected ? 'selected' : ''}>${esc(e)}</option>`).join('');
}

async function loadAgentPage(project) {
  const root = $('#agent-root');
  if (!root) return;
  try {
    const data = await api(`/api/projects/${project.id}/agent`);
    S.agent = { ...S.agent, ...data, selectedModel: S.agent.selectedModel || data.runners?.find((r) => r.id === 'hermes')?.models?.[0]?.id || '', selectedEffort: S.agent.selectedEffort || '' };
    const query = new URLSearchParams(location.hash.split('?')[1] || '');
    S.agent.selectedTaskId = query.has('task') ? query.get('task') : (S.agent.selectedTaskId || '');
    S.agent.selectedRunId = query.get('run') || '';
    root.innerHTML = agentHtml(project, data);
    const startPlan = bindAgentPage(project);
    const runId = root.querySelector('.agent-run')?.dataset.runId;
    if (runId) { bindAgentRun(project, runId, startPlan); watchAgentRun(project, runId, startPlan); }
  } catch (err) {
    root.innerHTML = `<div class="panel panel-pad"><p class="runtime-error">${esc(err.message)}</p><button class="btn btn-ghost" id="agent-retry">Повторить</button></div>`;
    $('#agent-retry')?.addEventListener('click', () => loadAgentPage(project));
  }
}

function agentHtml(project, data) {
  const runners = data.runners || [];
  const hermes = runners.find((r) => r.id === 'hermes');
  const selectedModel = hermes?.models?.find((m) => m.id === S.agent.selectedModel) || hermes?.models?.[0];
  if (!S.agent.selectedModel && selectedModel) S.agent.selectedModel = selectedModel.id;
  if (selectedModel && !selectedModel.efforts?.includes(S.agent.selectedEffort)) {
    S.agent.selectedEffort = selectedModel.efforts?.includes(selectedModel.default_effort) ? selectedModel.default_effort : (selectedModel.efforts?.[0] || '');
  }
  const tasks = data.tasks || [];
  const selectedTask = tasks.find((t) => t.id === S.agent.selectedTaskId);
  const draftDescription = selectedTask ? (S.agent.drafts?.[selectedTask.id] ?? selectedTask.description) : '';
  const selectedTaskAttachments = selectedTask ? sortedTaskAttachments(selectedTask) : [];
  const visionBlocked = selectedTaskAttachments.length > 0 && !selectedModel?.supports_vision;
  const run = (data.runs || []).find((item) => item.id === S.agent.selectedRunId
    && (!selectedTask || item.task_id === selectedTask.id))
    || (data.runs || []).find((item) => !selectedTask || item.task_id === selectedTask.id);
  const repo = data.repo;
  const canPlan = Boolean(hermes?.connected && repo?.repo_path && selectedModel && S.agent.selectedEffort && !visionBlocked && !(data.runs || []).some((item) => item.active));
  return `<div class="agent-layout">
    <section class="panel panel-pad">
      <div class="toolbar"><div><div class="kicker">AI Agent Control</div><h2 class="memory-title">AI-разработчик</h2><p class="hint">Выбор исполнителя и модели берётся из локального окружения. Открытие страницы не вызывает модель.</p></div><div class="chip-row"><button class="btn btn-ghost btn-sm" id="agent-refresh">Обновить discovery</button></div></div>
      <div id="agent-current-run">${run ? agentRunHtml(run, tasks, data.previews?.[run.id]) : '<div class="empty-state compact"><h3>Запусков пока нет</h3></div>'}</div>
      <div class="runner-grid">${runners.map(runnerHtml).join('')}</div>
      <div class="agent-form-grid">
        <label>Исполнитель<select class="input" id="agent-runner-select"><option value="hermes" ${hermes?.connected ? '' : 'disabled'}>Hermes + DeepSeek${hermes?.connected ? '' : ' · не подключён'}</option><option disabled>Codex CLI · используйте адаптер позже</option><option disabled>Claude Code · используйте адаптер позже</option></select></label>
        <label>Модель<select class="input" id="agent-model-select" ${!hermes?.models?.length ? 'disabled' : ''}>${hermes?.models?.length ? agentModelOptions(hermes.models, S.agent.selectedModel) : '<option>Нет доступных моделей</option>'}</select></label>
        <label>Усилие<select class="input" id="agent-effort-select" ${!selectedModel?.efforts?.length ? 'disabled' : ''}>${agentEffortOptions(selectedModel, S.agent.selectedEffort)}</select></label>
      </div>
      <p class="hint">${hermes?.connected ? `Фактический маршрут: Hermes CLI · provider <code>deepseek</code> · ${esc(hermes.version)}. Модели и effort получены из реального каталога DeepSeek.` : `<span class="runtime-error-inline">${esc(hermes?.error || 'Hermes недоступен')}</span>`}</p>
      <label>Задача<select class="input" id="agent-task-select"><option value="">— Новая задача —</option>${tasks.map((t) => `<option value="${esc(t.id)}" ${t.id === S.agent.selectedTaskId ? 'selected' : ''}>${esc(t.title)} · ${esc(t.status)}</option>`).join('')}</select></label>
      <label>Описание задачи<textarea class="textarea" id="agent-task-text" placeholder="Опишите улучшение обычным языком">${esc(draftDescription)}</textarea></label>
      ${taskComposerHtml(selectedTask, project, { textareaId: 'agent-task-text', allowAttachments: Boolean(selectedTask) })}
      ${visionBlocked ? `<p class="runtime-error">Модель <code>${esc(selectedModel?.id || '')}</code> не поддерживает изображения. План со скриншотами заблокирован: выберите vision-модель <code>deepseek-flash</code> или удалите вложения. Studio не будет имитировать визуальный анализ.</p>` : (selectedTaskAttachments.length && selectedModel?.supports_vision ? `<p class="hint">Визуальный ввод: ${selectedTaskAttachments.length} изображени${selectedTaskAttachments.length === 1 ? 'е' : 'я'}; Hermes загрузит каждое через поддерживаемый инструмент <code>vision_analyze</code> до подготовки плана.</p>` : '')}
      <p class="hint">Изменения описания сохраняются кнопкой «Сохранить черновик» без AI; «Подготовить план» — отдельное действие.</p>
      <div class="form-actions"><span class="hint">По умолчанию сначала план. Утверждение и изменение кода — отдельные действия.</span><button class="btn btn-accent" id="agent-plan-btn" ${canPlan ? '' : 'disabled'}>Подготовить план</button></div>
      ${!repo?.repo_path ? '<p class="runtime-error">Сначала привяжите Git-репозиторий во вкладке «Память».</p>' : ''}
      <div id="agent-job"></div>

    <details class="agent-history-details" ${(data.runs || []).length ? "" : "hidden"}>
      <summary>История запусков</summary>
      <div class="agent-history">${(data.runs || []).length ? data.runs.map((r) => `<div class="history-row"><div><a href="#/p/${esc(project.id)}/ai?task=${esc(r.task_id)}&amp;run=${esc(r.id)}"><strong>${esc(runStatusLabel(r))}</strong></a><span>${esc(runPhaseLabel(r))} · ${esc(r.requested_model)} · ${esc(r.requested_effort || 'effort —')}</span></div><time>${fmtDate(r.created_at)}</time></div>`).join('') : '<p class="hint">Пока нет.</p>'}</div>
      <p class="hint" style="margin-top:14px">Токены и стоимость показываются только когда Hermes возвращает usage. Для DeepSeek effort фиксируется как переданный, но не подтверждённый провайдером.</p>
    </details>
    </section>

  </div>`;
}

function safeAgentLog(run, maxLines = 40) {
  return (run.log || []).slice(-maxLines).map((entry) => {
    let message = String(entry.message || '').replace(/\s+/g, ' ').trim();
    message = message.replace(/data:image\/[^;,\s]+;base64,[A-Za-z0-9+/=]+/gi, '[image data redacted]');
    if (message.length > 700) message = `${message.slice(0, 700)}…`;
    const at = entry.at ? `${new Date(entry.at).toLocaleString('ru-RU')} ` : '';
    return `${at}${message}`;
  }).join('\n');
}

function agentDiagnosticReport(run) {
  const task = (S.agent.tasks || []).find((t) => t.id === run.task_id);
  return [
    'SAPUN Site Studio — диагностический отчёт AI-разработчика',
    `Run: ${run.id || '—'}`,
    `Task: ${run.task_id || '—'}${task?.title ? ` · ${task.title}` : ''}`,
    `Status: ${run.status || '—'}${run.phase ? ` / ${run.phase}` : ''}`,
    `Runner: ${run.runner || '—'}`,
    `Requested model: ${run.requested_model || '—'}`,
    `Effective model: ${run.effective_model || 'не подтверждено'}`,
    `Requested effort: ${run.requested_effort || '—'}`,
    `Created: ${run.created_at || '—'}`,
    `Finished: ${run.finished_at || '—'}`,
    `Branch: ${run.branch || '—'}`,
    `Worktree: ${run.worktree || '—'}`,
    `Commit: ${run.commit_sha || '—'}`,
    `Changed files: ${(run.changed_files || []).length}`,
    `Technical sessions: ${run.progress?.sessions || 0}`,
    `Last progress: ${run.progress?.last_progress_at || '—'}`,
    `Progress target: ${run.progress?.target || run.worktree || '—'}`,
    `Loop/error code: ${run.progress?.lastErrorCode || '—'}`,
    `Error: ${run.error || '—'}`,
    '',
    'Safe technical log:',
    (run.events || []).filter((entry) => entry.kind === 'technical').slice(-80).map((entry) => `${entry.at} ${entry.message}`).join('\n') || safeAgentLog(run, 80) || '—',
  ].join('\n');
}

const RUN_STATUS_LABELS = {
  QUEUED: 'В очереди',
  PLANNING: 'Подготовка плана',
  PLANNED: 'Ожидает утверждения плана',
  APPROVED: 'План утверждён',
  EXECUTING: 'Разработка выполняется',
  REVIEW: 'Изменения готовы к просмотру',
  ACCEPTED: 'Результат одобрен',
  COMPLETED: 'Применён к локальному проекту',
  RELEASED: 'Опубликован',
  STOPPED: 'Работа остановлена',
  STOPPING: 'Остановка выполняется',
  UNCONFIRMED: 'Состояние агента не подтверждено',
  ERROR: 'Ошибка',
};

function runStatusLabel(run) {
  if (run.status === 'ERROR') return String(run.phase).toLowerCase() === 'execute' ? 'Ошибка разработки' : 'Ошибка плана';
  return RUN_STATUS_LABELS[run.status] || run.status || '—';
}

function runPhaseLabel(run) {
  const phase = String(run.phase || '').toLowerCase();
  return ({ plan: 'Планирование', execute: 'Разработка', review: 'Проверка', accepted: 'Одобрение', integrated: 'Интеграция', released: 'Релиз' })[phase] || run.phase || '—';
}

function agentSteps(run, task) {
  const status = run.status;
  const taskStatus = task?.status;
  const planDone = ['APPROVED', 'IN_PROGRESS', 'REVIEW', 'ACCEPTED', 'COMPLETED', 'RELEASED'].includes(taskStatus)
    || ['APPROVED', 'EXECUTING', 'REVIEW', 'ACCEPTED', 'COMPLETED', 'RELEASED'].includes(status);
  const planCurrent = !planDone && ['PLANNING', 'PLANNED'].includes(status);
  const planError = status === 'ERROR' && String(run.phase || '').toLowerCase() === 'plan';
  const executeError = status === 'ERROR' && String(run.phase || '').toLowerCase() === 'execute';
  const executeStopped = status === 'STOPPED' && String(run.phase || '').toLowerCase() === 'execute';
  const executeRunning = status === 'EXECUTING';
  const executeDone = ['REVIEW', 'ACCEPTED', 'COMPLETED', 'RELEASED'].includes(status);
  const reviewCurrent = status === 'REVIEW';
  const reviewDone = ['ACCEPTED', 'COMPLETED', 'RELEASED'].includes(status);
  const acceptedCurrent = status === 'ACCEPTED';
  const acceptedDone = ['COMPLETED', 'RELEASED'].includes(status);
  const appliedDone = status === 'COMPLETED' || status === 'RELEASED';
  const appliedCurrent = status === 'COMPLETED';
  return [
    { key: 'plan', label: 'План утверждён', detail: planError ? 'План не подготовлен' : (planDone ? 'Утверждение сохранено' : (planCurrent ? 'План подготовлен, ждёт утверждения' : (executeError ? 'Утверждение сохранено' : 'Ожидает плана'))), state: planError ? 'error' : (planDone ? 'done' : (planCurrent ? 'current' : (executeError ? 'done' : 'pending'))) },
    { key: 'execute', label: 'Разработка', detail: executeError ? (run.worktree ? 'Остановлена ошибкой; worktree сохранён' : 'Остановлена ошибкой; изменений нет') : (executeStopped ? 'Остановлена владельцем; worktree сохранён' : (executeRunning ? `Выполняется в изолированном worktree${run.progress?.sessions ? ` · сессия ${run.progress.sessions}` : ''}` : (executeDone ? 'Завершена, результат не применялся автоматически' : 'Ожидает утверждения плана'))), state: executeError ? 'error' : (executeRunning ? 'current' : (executeDone ? 'done' : 'pending')) },
    { key: 'review', label: 'Изменения готовы к просмотру', detail: reviewCurrent ? 'Проверьте файлы и preview' : (reviewDone ? 'Результат проверен' : 'Ожидает изменений'), state: reviewCurrent ? 'current' : (reviewDone ? 'done' : 'pending') },
    { key: 'accepted', label: 'Результат одобрен', detail: acceptedCurrent ? 'Ожидает отдельного решения владельца' : (acceptedDone ? 'Одобрение сохранено' : 'Ожидает проверки'), state: acceptedCurrent ? 'current' : (acceptedDone ? 'done' : 'pending') },
    { key: 'applied', label: 'Применён к локальному проекту или опубликован', detail: status === 'RELEASED' ? 'Релиз подтверждён отдельно' : (appliedDone ? 'Применён к локальному source' : 'Ожидает отдельного применения'), state: appliedDone ? 'done' : (appliedCurrent ? 'current' : 'pending') },
  ];
}

function agentStepsHtml(run, task) {
  return `<ol class="agent-steps">${agentSteps(run, task).map((step, index) => `<li class="agent-step is-${step.state}" data-step="${step.key}"><span class="agent-step-index">${step.state === 'done' ? '✓' : (step.state === 'error' ? '!' : index + 1)}</span><div><strong>${esc(step.label)}</strong><span>${esc(step.detail)}</span></div></li>`).join('')}</ol>`;
}

function agentProgressHtml(run) {
  const progress = run.progress || {};
  const sessions = progress.sessions === undefined || progress.sessions === null ? 'не зафиксировано' : String(progress.sessions);
  const knownChanged = progress.changedCount ?? (Array.isArray(run.changed_files) && run.changed_files.length ? run.changed_files.length : null);
  const changed = knownChanged === null || knownChanged === undefined ? 'не зафиксировано' : String(knownChanged);
  const last = progress.last_progress_at ? fmtDate(progress.last_progress_at) : 'ещё не зафиксирован';
  return `<div class="agent-progress">
    <span><strong>Технических сессий:</strong> ${esc(sessions)}</span>
    <span><strong>Изменено файлов:</strong> ${esc(changed)}</span>
    <span><strong>Последний прогресс:</strong> ${esc(last)}</span>
    ${progress.target ? `<span><strong>Текущий target:</strong> <code>${esc(progress.target)}</code></span>` : ''}
    ${progress.checkpoint ? `<span><strong>Handoff:</strong> сохранён · ${esc(String((progress.checkpoint.actions || []).length))} действий</span>` : ''}
    ${progress.lastError ? `<span><strong>Последняя техническая ошибка:</strong> ${esc(String(progress.lastError).slice(0, 240))}</span>` : ''}
  </div>`;
}

function executionErrorReason(run) {
  let reason = String(run.error || '').trim();
  if (!reason) return 'Hermes не завершил разработку. Результат не принят.';
  if (/Готового плана нет|Провайдер Hermes вернул ошибку соединения/i.test(reason)) {
    return 'Hermes не завершил разработку. Плановый этап уже утверждён; результат разработки не принят.';
  }
  if (reason.length > 320) reason = `${reason.slice(0, 320)}…`;
  return reason;
}

function agentExecutionErrorHtml(run, canResume = false) {
  return `<div class="agent-error-card agent-execution-error" role="alert">
    <div class="kicker">Разработка завершилась ошибкой</div>
    <h3>План сохранён, но результат не принят</h3>
    <p class="agent-error-reason"><strong>${esc(executionErrorReason(run))}</strong></p>
    <p>План задачи и исходные материалы сохранены. Studio не применяла изменения к source, не публиковала сайт и не удаляла worktree.</p>
    <p class="hint">${run.worktree ? 'В изолированном worktree могут остаться незавершённые изменения. Их можно посмотреть или продолжить разработку с того же места; новые worktree не создаются.' : 'Изменений в worktree нет: разработка не успела создать рабочую копию.'}</p>
    ${agentProgressHtml(run)}
    <div class="chip-row">
      ${run.worktree ? `<button class="btn btn-accent btn-sm" data-agent-inspect="${esc(run.id)}">Проверить сохранившиеся изменения</button>` : ''}
      ${canResume ? `<button class="btn btn-accent btn-sm" data-agent-resume="${esc(run.id)}">Продолжить разработку</button>` : ''}
      <button class="btn btn-ghost btn-sm" data-copy-diagnostics data-run-id="${esc(run.id)}">Скопировать диагностический отчёт</button>
    </div>
    <div id="agent-inspect-result" class="agent-inspect-result" data-run-id="${esc(run.id)}"></div>
    <p class="hint">Продолжение использует тот же worktree, утверждённый план и выбранные модель/effort. Сохранённые файлы и контрольная точка передаются агенту.</p>
    <details class="agent-diagnostics">
      <summary>Показать техническую диагностику</summary>
      <pre>${esc(agentDiagnosticReport(run))}</pre>
    </details>
  </div>`;
}

function ownerPlanChecklist(task) {
  const plan = String(task?.plan_md || '');
  const goal = plan.match(/1\.\s*Цель и границы([\s\S]*?)(?:\n2\.|\n##|$)/i);
  if (!goal) return '';
  const items = [...goal[1].matchAll(/^\s*\d+\)\s*(.+)$/gm)]
    .map((match) => match[1].replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 8);
  if (!items.length) return '';
  return `<div class="agent-owner-checks"><h4>Замечания владельца из утверждённого плана</h4><ul>${items.map((item) => `<li>${esc(item.slice(0, 260))}</li>`).join('')}</ul><p class="hint">Это пункты плана, а не подтверждение их выполнения. Сверяйте результат с preview и diff.</p></div>`;
}

function agentCompletionReportHtml(run, task) {
  const files = run.changed_files || [];
  const fileWord = (n) => (n % 10 === 1 && n % 100 !== 11 ? 'файл' : ([2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'файла' : 'файлов'));
  const isReview = run.status === 'REVIEW';
  const title = isReview ? 'Изменения готовы к проверке' : (run.status === 'ACCEPTED' ? 'Результат одобрен, но ещё не применён' : (run.status === 'COMPLETED' ? 'Изменения применены к локальному проекту' : 'Релиз подтверждён'));
  return `<section class="agent-completion">
    <div class="kicker">${isReview ? 'Следующий шаг: визуальная проверка' : 'Статус результата'}</div>
    <h3>${esc(title)}</h3>
    <div class="agent-report-grid">
      <div><h4>Что изменено</h4><p>${files.length ? `Зафиксировано ${files.length} ${fileWord(files.length)} в worktree.` : 'Список файлов не зафиксирован; откройте diff ниже.'}</p><p class="hint">Слова исполнителя не заменяют проверку владельцем.</p></div>
      <div><h4>Что проверено</h4><p>Studio сохранила изолированный worktree и commit. Автоматические тесты и визуальная приёмка в этом отчёте не заявляются, если они не подтверждены отдельными evidence.</p></div>
      <div><h4>Что осталось</h4><p>${isReview ? 'Проверить diff и preview, затем одобрить или вернуть на доработку.' : 'При необходимости открыть preview или применить одобренный результат отдельным действием.'}</p></div>
      <div><h4>Артефакты</h4><p>${run.commit_sha ? `Commit <code>${esc(run.commit_sha)}</code>` : 'Commit не зафиксирован'}<br>${task?.plan_md ? 'Утверждённый план сохранён.' : ''}</p></div>
    </div>
    ${ownerPlanChecklist(task)}
    ${run.result_md ? `<details class="agent-agent-report"><summary>Отчёт исполнителя (не является подтверждением QA)</summary><pre>${esc(run.result_md.slice(0, 12000))}</pre></details>` : ''}
    <div class="chip-row">
      <button class="btn btn-ghost btn-sm" data-agent-inspect="${esc(run.id)}">Проверить файлы и diff</button>
      <button class="btn btn-ghost btn-sm" data-copy-diagnostics data-run-id="${esc(run.id)}">Скопировать отчёт</button>
    </div>
    <div id="agent-inspect-result" class="agent-inspect-result" data-run-id="${esc(run.id)}"></div>
  </section>`;
}

function agentPlanErrorHtml(run) {
  let reason = String(run.error || '').trim();
  reason = reason.replace(/\s*Смотрите журнал\.?/ig, '').trim();
  if (reason.length > 280) reason = `${reason.slice(0, 280)}…`;
  if (!reason) reason = 'Hermes завершился без готового плана.';
  return `<div class="agent-error-card" role="alert">
    <div class="kicker">План не подготовлен</div>
    <h3>Hermes не завершил подготовку плана</h3>
    <p class="agent-error-reason"><strong>${esc(reason)}</strong></p>
    <p>Описание задачи и прикреплённые скриншоты сохранены. Studio не применял изменений к исходному коду проекта и опубликованному сайту.</p>
    <p class="hint">Что делать дальше: проверьте текст задачи и техническую причину ниже, затем повторите подготовку плана. Это создаст отдельный запуск Hermes; одобрение плана по-прежнему останется отдельным действием.</p>
    <div class="chip-row">
      <button class="btn btn-accent btn-sm" data-agent-retry-plan>Повторить подготовку плана</button>
      <button class="btn btn-ghost btn-sm" data-copy-diagnostics data-run-id="${esc(run.id)}">Скопировать диагностический отчёт</button>
    </div>
    <details class="agent-diagnostics">
      <summary>Показать техническую диагностику</summary>
      <pre>${esc(agentDiagnosticReport(run))}</pre>
    </details>
  </div>`;
}

const AGENT_ACTIVITY = {
  preparing: 'Подготовка к запуску', restoring: 'Восстановление предыдущей сессии',
  running: 'Разработка выполняется', waiting_model: 'Ожидает ответа AI-модели',
  responding: 'Получает ответ модели', tool: 'Выполняет инструмент', testing: 'Тестирование',
  finalizing: 'Подготовка результата', stopping: 'Остановка выполняется',
  unconfirmed: 'Связь с агентом или его состояние не подтверждены', attention: 'Ожидает подтверждения действия',
};

function agentElapsed(start, end) {
  const ms = (end ? Date.parse(end) : Date.now()) - Date.parse(start);
  if (!Number.isFinite(ms)) return '—';
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes} мин ${seconds % 60} сек.` : `${seconds} сек.`;
}

function agentEventRows(events, technical = false) {
  return events.filter((entry) => (entry.kind === 'technical') === technical)
    .map((entry) => `<li data-seq="${entry.seq}"><time datetime="${esc(entry.at)}">${esc(new Date(entry.at).toLocaleTimeString('ru-RU'))}</time><span>${esc(entry.message)}</span></li>`).join('');
}

function agentPlanProgress(run) {
  const steps = (run.progress?.planSteps || []).map((step) =>
    !run.active && step.state === 'current' ? { ...step, state: 'attention', evidence: 'Завершение пункта не подтверждено.' } : step);
  if (!steps.length) return '';
  const labels = { pending: 'Ожидает', current: 'Выполняется', done: 'Выполнен',
    attention: 'Требует внимания', error: 'Ошибка', manual: 'Проверяет владелец' };
  const kinds = { criterion: 'Критерий приёмки', constraint: 'Ограничение' };
  const items = steps.filter((step) => step.kind !== 'heading');
  const confirmed = items.filter((step) => step.state === 'done').length;
  return `<section class="agent-plan-progress"><h4>Утверждённый план</h4>
    <p class="hint">Пунктов: ${items.length}. Подтверждено проверяемыми событиями: ${confirmed}. Пункты без файла или команды проверки Studio не отмечает: их принимает владелец.</p>
    <ol>${steps.map((step) => step.kind === 'heading'
    ? `<li class="plan-heading" data-plan-heading><strong>${esc(step.label)}</strong></li>`
    : `<li data-plan-kind="${esc(step.kind || 'task')}" data-plan-state="${esc(step.state)}" style="margin-left:${(step.level || 0) * 14}px"><span>${kinds[step.kind] ? `<em class="badge">${esc(kinds[step.kind])}</em> ` : ''}${esc(step.label)}${step.evidence ? `<small>${esc(step.evidence)}</small>` : ''}</span>
    <span class="badge ${step.state === 'done' ? 'ok' : step.state === 'error' ? 'err' : 'accent'}">${esc(labels[step.state] || labels.manual)}</span></li>`).join('')}</ol></section>`;
}

function agentProtectedHtml(run) {
  const info = run.protected;
  if (!info) return '';
  const conflicts = info.conflicts || [];
  const proposals = info.proposals || [];
  if (!conflicts.length && !proposals.length && !info.canRecheck) return '';
  const statusLabel = { pending: 'Ждёт решения владельца', approved: 'Одобрено, не применено', rejected: 'Отклонено', applied: 'Применено отдельным коммитом' };
  const decisionLabel = { proposed: 'Предложено агентом', approved: 'Одобрено', rejected: 'Отклонено', applied: 'Применено' };
  return `<section class="agent-protected" data-agent-protected>
    <h4>Защищённые файлы шаблона</h4>
    <p class="hint">Агент читает ${esc((info.paths || []).join('; '))}, но не меняет их. Утверждение плана не разрешает запись: изменение сохраняется как предложение, и владелец решает отдельно по точному diff.</p>
    ${conflicts.length ? `<div class="agent-blocked" data-protected-conflicts><strong>План просит изменить защищённый файл (${conflicts.length}).</strong>
      <ul>${conflicts.map((item) => `<li><code>${esc(item.path)}</code> · строка ${item.line} плана · ${esc(item.intent === 'deviation_log' ? 'запись в журнале отклонений' : 'изменение правил шаблона')}<br><span class="hint">${esc(item.text)}</span></li>`).join('')}</ul>
      <p class="hint">Агент получит запрет на запись. Если он всё же изменит файл, правка будет изъята из результата и показана ниже.</p></div>` : ''}
    ${proposals.map((item) => `<div class="agent-proposal" data-protected-proposal="${esc(item.id)}" data-status="${esc(item.status)}">
      <div class="agent-proposal-head"><code>${esc(item.path)}</code> <em class="badge">${esc(item.kind_label)}</em> <span class="badge ${item.status === 'rejected' ? 'err' : item.status === 'pending' ? 'accent' : 'ok'}">${esc(statusLabel[item.status] || item.status)}</span></div>
      <details ${item.status === 'pending' ? 'open' : ''}><summary>Точный diff · sha256 ${esc(item.patch_sha256.slice(0, 12))}</summary><pre>${esc(item.patch)}</pre></details>
      <div class="chip-row">
        ${item.status === 'pending' ? `<button class="btn btn-accent btn-sm" data-protected-decide="approve" data-id="${esc(item.id)}" data-path="${esc(item.path)}" data-sha="${esc(item.patch_sha256)}">Одобрить именно этот diff</button>
        <button class="btn btn-ghost btn-sm" data-protected-decide="reject" data-id="${esc(item.id)}" data-path="${esc(item.path)}" data-sha="${esc(item.patch_sha256)}">Отклонить</button>` : ''}
        ${item.status === 'approved' && run.status === 'REVIEW' ? `<button class="btn btn-accent btn-sm" data-protected-apply="${esc(item.id)}">Применить отдельным коммитом</button>` : ''}
      </div>
      <ul class="agent-attempts">${(item.history || []).map((entry) => `<li><span>${dateAttempt(entry.at)} · ${esc(decisionLabel[entry.decision] || entry.decision)}${entry.note ? ` · ${esc(entry.note)}` : ''}</span></li>`).join('')}</ul>
    </div>`).join('')}
    ${info.canRecheck ? `<div class="agent-blocked"><strong>Результат отклонён из-за защищённого файла.</strong> Остальные правки сохранены в рабочей копии.
      <div class="chip-row"><button class="btn btn-accent btn-sm" id="agent-recheck">Перепроверить сохранённый результат без AI</button></div>
      <p class="hint">Studio восстановит защищённые файлы, сохранит их правки как предложения и повторно проведёт обычную проверку. Агент не запускается, токены не тратятся.</p></div>` : ''}
  </section>`;
}

function agentAttemptHtml(run) {
  const attempt = run.attempt;
  if (!attempt) return '';
  const metrics = attempt.metrics || {};
  const usage = run.usage_view || {};
  const fmt = (value) => new Intl.NumberFormat('ru-RU').format(value);
  const source = { receipt: 'по квитанции Hermes', session: 'по счётчику сессии', legacy: 'по данным запуска до учёта попыток; может быть неполным' };
  const current = usage.attempt?.tokens;
  const total = usage.task?.tokens;
  const tokenCell = (value, note) => value === null || value === undefined
    ? '<span class="hint">Нет подтверждённых данных</span>' : `${esc(fmt(value))}${note ? `<small>${esc(note)}</small>` : ''}`;
  const spend = usage.task || {};
  const cost = typeof usage.attempt?.cost === 'number' && usage.attempt.cost > 0 ? usage.attempt.cost : null;
  const date = (value) => value ? esc(new Date(value).toLocaleString('ru-RU', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
  })) : '—';
  return `<dl class="agent-observation">
    <div><dt>Текущая попытка</dt><dd>${date(attempt.started_at)}</dd></div>
    <div><dt>Длительность</dt><dd data-agent-elapsed data-start="${esc(attempt.started_at)}" data-end="${esc(attempt.finished_at)}">${agentElapsed(attempt.started_at, attempt.finished_at)}</dd></div>
    <div><dt>Последний сигнал</dt><dd>${date(attempt.agent_seen_at)}</dd></div>
    <div><dt>Последнее действие</dt><dd>${date(run.progress?.last_progress_at)}</dd></div>
    <div><dt>Изменено файлов</dt><dd>${esc(run.active ? (metrics.changedCount ?? '—') : (run.progress?.changedCount ?? metrics.changedCount ?? run.changed_files?.length ?? '—'))}</dd></div>
    <div><dt>Вызовы модели</dt><dd>${esc(metrics.calls ?? '—')}</dd></div>
    <div><dt>Токены · эта попытка</dt><dd data-usage-attempt>${tokenCell(current, source[usage.attempt?.source])}</dd></div>
    <div><dt>Токены · вся задача</dt><dd data-usage-task>${tokenCell(total, spend.partial ? `подтверждено ${spend.confirmedAttempts} из ${spend.attempts} попыток` : (spend.attempts > 1 ? `попыток: ${spend.attempts}` : ''))}</dd></div>
    ${cost !== null ? `<div><dt>Стоимость · эта попытка</dt><dd>${esc(new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 }).format(cost))}</dd></div>` : ''}
  </dl>`;
}

function agentJournalHtml(run) {
  if (!run.attempt) return '';
  const events = run.events || [];
  return `<section class="agent-journal"><h4>Журнал работы</h4>
      <ol class="agent-timeline" data-agent-timeline>${agentEventRows(events)}</ol>
      ${events.some((entry) => entry.kind !== 'technical') ? '' : '<p class="hint">Здесь появятся подтверждённые события.</p>'}
    </section>
    <details class="agent-log" data-keep-open="technical"><summary>Технический журнал</summary>
      <ol class="agent-timeline" data-agent-technical>${agentEventRows(events, true)}</ol>
      <button class="btn btn-ghost btn-sm" data-agent-history="${esc(run.attempt.id)}">Показать историю событий</button>
      <div data-agent-history-content></div>
    </details>
    <details class="agent-log" data-keep-open="attempts"><summary>История попыток · ${run.attempts.length}</summary>
      <ul class="agent-attempts">${run.attempts.map((attempt) => `<li>
        <span>${dateAttempt(attempt.started_at)} · ${esc(({ done: 'Завершена', stopped: 'Остановлена', error: 'Ошибка', unknown: 'Требует проверки' })[attempt.outcome] || 'В работе')}</span>
        <button class="btn btn-ghost btn-sm" data-agent-history="${esc(attempt.id)}">События</button><div data-agent-history-content></div>
      </li>`).join('')}</ul>
    </details>`;
}

function dateAttempt(value) {
  return esc(fmtDate(value));
}

function agentRunHtml(run, tasks, preview = null) {
  const task = tasks.find((t) => t.id === run.task_id);
  const approvedPlan = task?.plan_md || (run.status === 'PLANNED' || run.status === 'APPROVED' ? run.result_md : '');
  const isExecutionError = run.status === 'ERROR' && String(run.phase || '').toLowerCase() === 'execute';
  const isPlanError = run.status === 'ERROR' && !isExecutionError;
  const isSuccessfulResult = ['REVIEW', 'ACCEPTED', 'COMPLETED', 'RELEASED'].includes(run.status);
  const canApprove = run.status === 'PLANNED' && task?.status === 'PLANNED';
  const canExecute = ['PLANNED', 'APPROVED'].includes(run.status) && task?.status === 'APPROVED';
  const canReview = run.status === 'REVIEW' && task?.status === 'REVIEW';
  const canApply = run.status === 'ACCEPTED' && task?.status === 'ACCEPTED';
  const canPreview = ['REVIEW', 'ACCEPTED', 'COMPLETED'].includes(run.status);
  const recovery = run.recovery || {};
  const canResume = !run.active && recovery.canResume === true && ['ERROR', 'STOPPED'].includes(run.status)
    && String(run.phase || '').toLowerCase() === 'execute'
    && task?.status === 'APPROVED' && Boolean(run.worktree) && Boolean(task?.plan_md || run.result_md);
  const resumeBlocked = !run.active && ['ERROR', 'STOPPED'].includes(run.status) && !canResume && Boolean(recovery.reason);
  const statusLabel = run.activity === 'running' && run.phase === 'plan' ? 'Планирование'
    : AGENT_ACTIVITY[run.activity] || runStatusLabel(run);
  const statusKind = run.status === 'ERROR' || run.activity === 'unconfirmed' ? 'err' : (isSuccessfulResult ? 'ok' : 'accent');
  const canReconcile = recovery.canReconcile === true;
  const canManualRelease = recovery.canManualRelease === true;
  const canStop = run.active && run.attempt && !run.attempt.outcome && run.attempt.activity !== 'finalizing';
  const stopPending = canStop && run.attempt.stop_requested_at;
  return `<div class="agent-run" data-run-id="${esc(run.id)}" data-run-status="${esc(run.status)}" data-run-phase="${esc(run.phase || '')}">
    <div class="agent-run-head">
      <div><h3>${esc(task?.title || 'AI-разработчик')}</h3>
        <div class="agent-status-line" role="status">${run.active && run.activity !== 'unconfirmed' ? '<i class="agent-live-dot" aria-hidden="true"></i>' : ''}
          <span class="badge ${statusKind}">${esc(statusLabel)}</span><span class="hint">${esc(runPhaseLabel(run))}</span></div>
      </div>
      <div class="chip-row">
        ${canReconcile ? `<button class="btn btn-ghost btn-sm" id="agent-reconcile">${recovery.state === 'legacy_unverified' ? 'Проверить предыдущий запуск' : 'Проверить состояние'}</button>` : ''}
        ${canManualRelease ? '<button class="btn btn-ghost btn-sm" id="agent-release-manual">Подтвердить вручную, что агент не работает</button>' : ''}
        ${canStop || (canReconcile && recovery.state !== 'legacy_unverified') ? `<button class="btn btn-ghost btn-sm" id="agent-stop" ${stopPending ? 'disabled' : ''}>${stopPending ? 'Останавливается…' : (run.phase === 'plan' ? 'Остановить планирование' : 'Остановить разработку')}</button>` : ''}
      </div>
    </div>
    <p class="hint" data-agent-refresh-status hidden></p>
    ${resumeBlocked ? `<p class="agent-blocked" role="status" data-recovery-state="${esc(recovery.state)}"><strong>Продолжение заблокировано.</strong> ${esc(recovery.reason)}</p>` : ''}
    ${run.activity === 'unconfirmed' ? '<p class="hint">Studio проверяет, доступно ли состояние агента. Продолжение станет доступно после подтверждения завершения предыдущей попытки.</p>' : ''}
    ${agentAttemptHtml(run)}
    <p class="agent-facts">${esc(run.runner)} · ${esc(run.effective_model || run.requested_model || 'Модель неизвестна')}
      · effort ${esc(run.effective_effort || (run.requested_effort ? 'запрошен ' + run.requested_effort + ', подтверждения нет' : '—'))}</p>
    ${isExecutionError ? agentExecutionErrorHtml(run, canResume) : (isPlanError ? agentPlanErrorHtml(run) : '')}
    ${run.status === 'STOPPED' && approvedPlan ? '<p class="hint">Утверждённый план и сохранённые изменения доступны для продолжения.</p>' : ''}
    <div class="chip-row task-actions">
      ${canApprove ? '<button class="btn btn-accent btn-sm" id="agent-approve">Утвердить план</button>' : ''}
      ${canExecute ? '<button class="btn btn-accent btn-sm" id="agent-execute">Запустить разработку</button>' : ''}
      ${run.status === 'STOPPED' && canResume ? `<button class="btn btn-accent btn-sm" data-agent-resume="${esc(run.id)}">Продолжить разработку</button>` : ''}
    ${canReview ? '<button class="btn btn-ghost btn-sm" id="agent-revise">Вернуть на доработку</button><button class="btn btn-accent btn-sm" id="agent-accept">Одобрить работу</button>' : ''}
      ${canApply ? '<button class="btn btn-accent btn-sm" id="agent-apply">Применить в исходный проект</button>' : ''}
    </div>
    ${agentProtectedHtml(run)}
    ${agentPlanProgress(run)}
    ${agentJournalHtml(run)}
    ${isSuccessfulResult ? agentCompletionReportHtml(run, task) : ''}
    ${preview ? `<div class="preview-panel"><span class="badge ok">preview запущен</span><a class="btn btn-ghost btn-sm" id="agent-preview-open" href="${esc(preview.url)}" target="_blank" rel="noreferrer">Открыть preview</a><button class="btn btn-ghost btn-sm" id="agent-preview-stop">Остановить preview</button></div>` : (canPreview ? '<div class="preview-panel"><button class="btn btn-ghost btn-sm" id="agent-preview">Запустить проект с AI-изменениями</button></div>' : '')}
    ${approvedPlan ? `<details class="task-plan" data-keep-open="plan" ${run.status === 'PLANNED' || run.status === 'APPROVED' ? 'open' : ''}><summary>Текст утверждённого плана</summary><pre>${esc(approvedPlan)}</pre></details>` : ''}
    <details class="agent-log" data-keep-open="diagnostics"><summary>Файлы и диагностика</summary>
      ${agentStepsHtml(run, task)}
      ${agentProgressHtml(run)}
      ${run.applied_sha ? `<p class="hint">Applied source commit: <code>${esc(run.applied_sha)}</code></p>` : ''}
      ${run.worktree ? `<p class="hint">Worktree <code>${esc(run.worktree)}</code></p>` : ''}
      ${run.changed_files?.length ? `<ul class="file-list">${run.changed_files.map((f) => `<li>${esc(f.path || f)}</li>`).join('')}</ul>` : ''}
      ${run.commit_sha ? '<button class="btn btn-ghost btn-sm" id="agent-diff">Показать Git diff worktree</button><pre id="agent-diff-content" hidden></pre>' : ''}
      ${!run.attempt ? `<pre>${esc(safeAgentLog(run, 100))}</pre>` : ''}
    </details>
  </div>`;
}

function agentInspectResultHtml(data) {
  if (!data.hasChanges) {
    return '<div class="agent-inspect-empty"><strong>Изменений нет.</strong><p class="hint">В сохранённом worktree не найдено изменённых или новых файлов. План и задача сохранены.</p></div>';
  }
  const files = (data.files || []).slice(0, 200).map((file) => `<li><code>${esc(file.status || 'M')}</code> ${esc(file.path || file)}</li>`).join('');
  return `<div class="agent-inspect-card">
    <p><strong>Найдено изменённых файлов: ${data.files?.length || 0}.</strong> Это только просмотр сохранённого worktree; изменения не применялись.</p>
    <ul class="agent-inspect-files">${files}</ul>
    ${data.diffStat ? `<pre class="agent-inspect-stat">${esc(data.diffStat)}</pre>` : ''}
    ${data.diff ? `<details class="agent-inspect-diff"><summary>Показать diff (${data.truncated ? 'обрезан' : 'полный'})</summary><pre>${esc(data.diff)}</pre></details>` : ''}
  </div>`;
}

async function loadAgentInspection(project, runId, button) {
  const target = document.querySelector('#agent-inspect-result');
  if (!target) return;
  const oldText = button?.textContent;
  if (button) { button.disabled = true; button.textContent = 'Проверяю worktree…'; }
  target.innerHTML = '<p class="hint">Читаю сохранённый worktree; исходный проект не изменяется.</p>';
  try {
    const data = await api(`/api/projects/${project.id}/agent/runs/${encodeURIComponent(runId)}/inspect`);
    target.innerHTML = agentInspectResultHtml(data);
  } catch (err) {
    target.innerHTML = `<p class="runtime-error">Не удалось прочитать сохранённые изменения: ${esc(err.message)}</p>`;
  } finally {
    if (button) { button.disabled = false; button.textContent = oldText; }
  }
}

function bindAgentPage(project) {
  const hermes = S.agent.runners?.find((r) => r.id === 'hermes');
  const selectedTask = (S.agent.tasks || []).find((t) => t.id === S.agent.selectedTaskId);
  const currentDescription = () => {
    const value = $('#agent-task-text')?.value;
    if (value !== undefined && S.agent.selectedTaskId) S.agent.drafts[S.agent.selectedTaskId] = value;
    return value;
  };
  const composer = document.querySelector('#agent-root [data-composer]');
  bindTaskComposer(project, selectedTask || null, composer, {
    textareaId: 'agent-task-text',
    onTaskUpdated: () => {
      currentDescription();
      renderAgent(project);
    },
  });
  $('#agent-task-text')?.addEventListener('input', () => {
    if (S.agent.selectedTaskId) S.agent.drafts[S.agent.selectedTaskId] = $('#agent-task-text').value;
  });
  $('#agent-refresh')?.addEventListener('click', async () => {
    try { await api(`/api/projects/${project.id}/agent/discover`, { method: 'POST' }); toast('Discovery обновлён'); await loadAgentPage(project); }
    catch (err) { toast(err.message, true); }
  });
  const onModelChange = () => {
    currentDescription();
    S.agent.selectedModel = $('#agent-model-select').value;
    const model = hermes?.models?.find((m) => m.id === S.agent.selectedModel);
    S.agent.selectedEffort = model?.efforts?.includes(model.default_effort) ? model.default_effort : (model?.efforts?.[0] || '');
    renderAgent(project);
  };
  $('#agent-model-select')?.addEventListener('change', onModelChange);
  $('#agent-effort-select')?.addEventListener('change', () => { S.agent.selectedEffort = $('#agent-effort-select').value; });
  $('#agent-task-select')?.addEventListener('change', () => {
    currentDescription();
    S.agent.selectedTaskId = $('#agent-task-select').value;
    location.hash = `#/p/${project.id}/ai?task=${encodeURIComponent(S.agent.selectedTaskId)}`;
  });
  const startPlan = async () => {
    const taskId = $('#agent-task-select').value;
    const description = $('#agent-task-text').value.trim();
    if (taskId) S.agent.drafts[taskId] = description;
    if (!taskId && !description) { toast('Опишите задачу или выберите существующую', true); return; }
    try {
      const data = await api(`/api/projects/${project.id}/agent/plan`, { method: 'POST', body: {
        taskId: taskId || undefined, description, model: S.agent.selectedModel, effort: S.agent.selectedEffort,
      } });
      S.agent.selectedTaskId = data.task_id || data.task?.id || '';
      history.replaceState(null, '', `#/p/${project.id}/ai?task=${encodeURIComponent(S.agent.selectedTaskId)}&run=${encodeURIComponent(data.runId)}`);
      applyAgentSnapshot(project, data, startPlan);
      watchAgentRun(project, data.runId, startPlan);
    } catch (err) { toast(err.message, true); await loadAgentPage(project); }
  };
  $('#agent-plan-btn')?.addEventListener('click', startPlan);
  return startPlan;
}

function bindAgentRun(project, runId, startPlan) {
  const routeFresh = async () => {
    const fresh = await refreshProjectData(project);
    await loadAgentPage(fresh);
  };
  const current = () => (S.agent.runs || []).find((item) => item.id === runId);
  const agentCommand = async (action, button) => {
    if (button) button.disabled = true;
    try {
      const snapshot = await api(`/api/projects/${project.id}/agent/${action}`, { method: 'POST', body: { runId } });
      applyAgentSnapshot(project, snapshot, startPlan);
      watchAgentRun(project, runId, startPlan);
    } catch (err) {
      if (button?.isConnected) button.disabled = false;
      toast(err.message, true);
    }
  };
  document.querySelectorAll('[data-agent-history]').forEach((button) => button.addEventListener('click', async () => {
    const target = button.parentElement.querySelector('[data-agent-history-content]');
    const next = Number(button.dataset.after) || 0;
    try {
      const snapshot = await api(`/api/projects/${project.id}/agent/runs/${runId}?attempt=${button.dataset.agentHistory}&after=${next}&history=1`);
      const events = snapshot.run.events;
      target.insertAdjacentHTML('beforeend', `<ol class="agent-timeline">${events.map((entry) =>
        `<li><time>${esc(new Date(entry.at).toLocaleTimeString('ru-RU'))}</time><span>${esc(entry.message)}</span></li>`).join('')}</ol>`);
      button.dataset.after = events.at(-1)?.seq || next;
      button.textContent = events.length === 200 ? 'Следующие события' : 'История загружена';
      button.disabled = events.length < 200;
    } catch (err) { toast(err.message, true); }
  }));
  document.querySelectorAll('[data-agent-retry-plan]').forEach((button) => button.addEventListener('click', startPlan));
  document.querySelectorAll('[data-copy-diagnostics]').forEach((button) => {
    button.addEventListener('click', async () => {
      const run = (S.agent.runs || []).find((item) => item.id === button.dataset.runId);
      if (!run) { toast('Диагностический отчёт не найден', true); return; }
      const text = agentDiagnosticReport(run);
      try {
        await navigator.clipboard.writeText(text);
        toast('Диагностический отчёт скопирован');
      } catch {
        const area = document.createElement('textarea');
        area.value = text;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        try { document.execCommand('copy'); toast('Диагностический отчёт скопирован'); }
        catch { toast('Не удалось скопировать отчёт', true); }
        area.remove();
      }
    });
  });
  document.querySelectorAll('[data-agent-inspect]').forEach((button) => {
    button.addEventListener('click', () => loadAgentInspection(project, button.dataset.agentInspect, button));
  });
  document.querySelectorAll('[data-agent-resume]').forEach((button) =>
    button.addEventListener('click', () => agentCommand('resume', button)));
  document.querySelectorAll('[data-protected-decide]').forEach((button) => button.addEventListener('click', async () => {
    const approve = button.dataset.protectedDecide === 'approve';
    if (approve && !window.confirm(`Одобрить именно этот diff для ${button.dataset.path}? Одобрение не меняет файл само: применение выполняется отдельным действием.`)) return;
    button.disabled = true;
    try {
      const snapshot = await api(`/api/projects/${project.id}/agent/protected/${button.dataset.id}/decide`, { method: 'POST',
        body: { decision: button.dataset.protectedDecide, path: button.dataset.path, patchSha256: button.dataset.sha } });
      applyAgentSnapshot(project, snapshot, startPlan);
    } catch (err) { button.disabled = false; toast(err.message, true); }
  }));
  document.querySelectorAll('[data-protected-apply]').forEach((button) => button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      applyAgentSnapshot(project, await api(`/api/projects/${project.id}/agent/protected/${button.dataset.protectedApply}/apply`, { method: 'POST', body: {} }), startPlan);
      toast('Одобренное изменение применено отдельным коммитом');
    } catch (err) { button.disabled = false; toast(err.message, true); }
  }));
  $('#agent-recheck')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      applyAgentSnapshot(project, await api(`/api/projects/${project.id}/agent/runs/${runId}/recheck`, { method: 'POST', body: {} }), startPlan);
      toast('Результат перепроверен без AI');
    } catch (err) { button.disabled = false; toast(err.message, true); }
  });
  $('#agent-approve')?.addEventListener('click', async () => {
    const run = current();
    if (run.protected?.conflicts?.length && !window.confirm('План просит изменить защищённые файлы шаблона. Утверждение НЕ разрешает такую запись: агент получит запрет, а его предложение вы рассмотрите отдельно. Утвердить план?')) return;
    try { await api(`/api/projects/${project.id}/tasks/${run.task_id}`, { method: 'PATCH', body: { status: 'APPROVED' } }); toast('План утверждён'); await routeFresh(); }
    catch (err) { toast(err.message, true); }
  });
  $('#agent-execute')?.addEventListener('click', (event) => agentCommand('execute', event.currentTarget));
  $('#agent-stop')?.addEventListener('click', (event) => agentCommand('stop', event.currentTarget));
  $('#agent-reconcile')?.addEventListener('click', (event) => agentCommand('reconcile', event.currentTarget));
  $('#agent-release-manual')?.addEventListener('click', async (event) => {
    if (!window.confirm('Подтвердить, что AI-агент для этого запуска не работает? Studio ещё раз проверит процессы рабочей копии и сессии Hermes. Если вы ошибётесь, две копии агента могут менять одни файлы.')) return;
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const snapshot = await api(`/api/projects/${project.id}/agent/release-manual`, { method: 'POST', body: { runId, confirm: true } });
      applyAgentSnapshot(project, snapshot, startPlan);
      watchAgentRun(project, runId, startPlan);
    } catch (err) { if (button.isConnected) button.disabled = false; toast(err.message, true); }
  });
  $('#agent-preview')?.addEventListener('click', async () => {
    const run = current();
    try {
      const data = await api(`/api/projects/${project.id}/agent/preview`, { method: 'POST', body: { runId: run.id } });
      showAgentJob();
      await pollJob(data.jobId, { onLog: showAgentJobLog, onDone: async () => { toast('Preview AI-изменений запущен'); await routeFresh(); } });
    } catch (err) { toast(err.message, true); await loadAgentPage(project); }
  });
  $('#agent-preview-stop')?.addEventListener('click', async () => {
    const run = current();
    try { await api(`/api/projects/${project.id}/agent/preview/stop`, { method: 'POST', body: { runId: run.id } }); toast('Preview остановлен'); await routeFresh(); }
    catch (err) { toast(err.message, true); }
  });
  $('#agent-diff')?.addEventListener('click', async () => {
    const run = current();
    const out = $('#agent-diff-content');
    if (!out) return;
    try {
      const data = await api(`/api/projects/${project.id}/agent/runs/${run.id}/diff`);
      out.textContent = data.diff || 'Diff пуст';
      out.hidden = false;
    } catch (err) { toast(err.message, true); }
  });
  $('#agent-accept')?.addEventListener('click', async () => {
    const run = current();
    try { await api(`/api/projects/${project.id}/tasks/${run.task_id}`, { method: 'PATCH', body: { status: 'ACCEPTED' } }); toast('Работа одобрена; код ожидает интеграции'); await routeFresh(); }
    catch (err) { toast(err.message, true); }
  });
  $('#agent-apply')?.addEventListener('click', async () => {
    const run = current();
    if (!window.confirm('Применить одобренный worktree в исходный проект? Создаётся отдельный commit в source; push/deploy не выполняются.')) return;
    try {
      const data = await api(`/api/projects/${project.id}/tasks/${run.task_id}/apply`, { method: 'POST' });
      toast(data.memoryWarning || 'Код интегрирован в исходный проект', Boolean(data.memoryWarning));
      await routeFresh();
    } catch (err) { toast(err.message, true); }
  });
  $('#agent-revise')?.addEventListener('click', async () => {
    const run = current();
    const task = (S.agent.tasks || []).find((t) => t.id === run.task_id);
    const note = window.prompt('Что вернуть на доработку? Комментарий останется в задаче.');
    if (note === null) return;
    try {
      const body = { status: 'APPROVED' };
      if (note.trim() && task?.description) body.description = `${task.description}\n\nВозврат на доработку: ${note.trim()}`;
      await api(`/api/projects/${project.id}/tasks/${run.task_id}`, { method: 'PATCH', body });
      toast('Задача возвращена на доработку');
      await routeFresh();
    } catch (err) { toast(err.message, true); }
  });
}

let agentWatchToken;

function applyAgentSnapshot(project, snapshot, startPlan) {
  const panel = $('#agent-current-run');
  if (!panel || !location.hash.startsWith(`#/p/${project.id}/ai`)) return;
  const { run, task, preview } = snapshot;
  const previous = S.agent.runs?.find((item) => item.id === run.id);
  if (previous?.attempt?.id && previous.attempt.id === run.attempt?.id && snapshot.incremental) {
    const events = new Map((previous.events || []).map((entry) => [entry.seq, entry]));
    for (const entry of run.events || []) events.set(entry.seq, entry);
    run.events = [...events.values()].slice(-250);
  }
  S.agent.runs = [run, ...(S.agent.runs || []).filter((item) => item.id !== run.id)];
  if (task) S.agent.tasks = [task, ...(S.agent.tasks || []).filter((item) => item.id !== task.id)];
  S.agent.previews = { ...S.agent.previews, [run.id]: preview };
  const expanded = new Map([...panel.querySelectorAll('[data-keep-open]')].map((el) => [el.dataset.keepOpen, el.open]));
  const scroll = [...panel.querySelectorAll('.agent-timeline')].map((el) => ({
    top: el.scrollTop, following: el.scrollHeight - el.scrollTop - el.clientHeight <= 12,
  }));
  const focused = document.activeElement;
  const focusId = panel.contains(focused) ? focused.id : '';
  const history = [...panel.querySelectorAll('[data-agent-history-content]')].map((element) => element.innerHTML);
  const historyButtons = [...panel.querySelectorAll('[data-agent-history]')].map((button) =>
    ({ text: button.textContent, disabled: button.disabled, after: button.dataset.after }));
  panel.innerHTML = agentRunHtml(run, S.agent.tasks, preview);
  if (previous?.attempt?.id === run.attempt?.id && run.attempt?.id) {
    panel.querySelectorAll('[data-agent-history-content]').forEach((element, index) => {
      if (history[index]) element.innerHTML = history[index];
    });
    panel.querySelectorAll('[data-agent-history]').forEach((button, index) => {
      const saved = historyButtons[index];
      if (!saved?.after) return;
      button.textContent = saved.text;
      button.disabled = saved.disabled;
      button.dataset.after = saved.after;
    });
  }
  panel.querySelectorAll('[data-keep-open]').forEach((el) => {
    if (expanded.has(el.dataset.keepOpen) && previous?.status === run.status) el.open = expanded.get(el.dataset.keepOpen);
  });
  panel.querySelectorAll('.agent-timeline').forEach((el, index) => {
    el.scrollTop = !scroll[index] || scroll[index].following ? el.scrollHeight : scroll[index].top;
  });
  if (focusId) document.getElementById(focusId)?.focus({ preventScroll: true });
  const planButton = $('#agent-plan-btn');
  const blocked = Boolean($('#agent-model-select')?.disabled || !S.agent.repo?.repo_path);
  const selected = S.agent.tasks.find((item) => item.id === S.agent.selectedTaskId);
  const model = S.agent.runners?.find((item) => item.id === 'hermes' && item.connected)?.models?.find((item) => item.id === S.agent.selectedModel);
  if (planButton) planButton.disabled = blocked || !model || !S.agent.selectedEffort ||
    Boolean(sortedTaskAttachments(selected).length && !model.supports_vision) || S.agent.runs.some((item) => item.active);

  bindAgentRun(project, run.id, startPlan);
}

function watchAgentRun(project, runId, startPlan) {
  const panel = $('#agent-current-run');
  if (!panel) return;
  const token = Symbol();
  agentWatchToken = token;
  let previousSignature = '';
  const stillWatching = () => agentWatchToken === token && panel.isConnected;
  const poll = async () => {
    if (!stillWatching()) return;
    const previous = S.agent.runs?.find((run) => run.id === runId);
    const attempt = previous?.attempt;
    const seq = previous?.events?.at(-1)?.seq;
    const query = attempt && seq ? `?attempt=${attempt.id}&after=${seq}` : '';
    try {
      const snapshot = await api(`/api/projects/${project.id}/agent/runs/${runId}${query}`);
      if (!stillWatching()) return;
      snapshot.incremental = Boolean(query && snapshot.run.attempt?.id === attempt.id);
      const { run } = snapshot;
      const signature = JSON.stringify([run.updated_at, run.activity, run.attempt, run.events?.at(-1)?.seq || seq, snapshot.task?.updated_at, snapshot.preview]);
      const notice = panel.querySelector('[data-agent-refresh-status]');
      if (signature !== previousSignature || (notice && !notice.hidden)) {
        applyAgentSnapshot(project, snapshot, startPlan);
        previousSignature = signature;
      }
      if (!run.active) return;
    } catch {
      if (!stillWatching()) return;
      const notice = panel.querySelector('[data-agent-refresh-status]');
      if (notice) { notice.hidden = false; notice.textContent = 'Связь со Studio прервалась. Показываю последнее полученное состояние и повторяю подключение.'; }
    }
    setTimeout(poll, 1200);
  };
  void poll();
}

setInterval(() => {
  const timer = document.querySelector('[data-agent-elapsed]');
  if (timer && !timer.dataset.end) timer.textContent = agentElapsed(timer.dataset.start, '');
}, 1000);

function showAgentJob() {
  const root = $('#agent-job');
  if (root) root.innerHTML = '<div class="job-panel"><div class="job-head"><strong>AI выполняет запрос…</strong><span class="badge">running</span></div><div class="job-log" id="agent-job-log"></div><div class="progress-bar"><i></i></div></div>';
}
function showAgentJobLog(job) {
  const log = $('#agent-job-log');
  if (!log) return;
  log.innerHTML = (job.log || []).slice(-25).map((l) => `<div><span class="t">${new Date(l.at).toLocaleTimeString('ru-RU')}</span>${esc(l.message)}</div>`).join('');
}

/* ---------------- Releases ---------------- */
function renderReleases(project) {
  const releases = project.releases || [];
  const body = `<div class="task-layout">
    <section class="panel panel-pad">
      <div class="kicker">Релизы</div><h2 class="memory-title">История версий</h2>
      <p class="hint">Запись RELEASED возможна только с подтверждёнными SHA и URL. Кнопка публикации сама по себе не является релизом; автоматического deploy нет.</p>
      <div class="release-list" style="margin-top:20px">${releases.length ? releases.map((r) => `<article class="release-card"><div class="chip-row"><span class="badge ${r.environment === 'production' ? 'ok' : 'accent'}">${esc(r.environment)}</span><span class="badge">${esc(r.version || '—')}</span></div><h3>${esc(r.summary || 'Релиз')}</h3><p class="hint">${esc(r.sha)}${r.url ? ` · <a href="${esc(r.url)}" target="_blank" rel="noreferrer">${esc(r.url)} ↗</a>` : ''}</p><p class="hint">${fmtDate(r.released_at || r.created_at)}${r.rollback ? ` · rollback: ${esc(r.rollback)}` : ''}</p></article>`).join('') : '<div class="empty-state compact"><h3>Релизов нет</h3><p>Локальная версия и preview ещё не публиковались.</p></div>'}</div>
    </section>
    <aside class="panel panel-pad"><div class="kicker muted">Зафиксировать подтверждённый релиз</div><form id="release-form" class="form-stack"><label>Задача (необязательно)<select class="input" name="taskId"><option value="">— не менять задачу —</option>${(project.tasks || []).filter((t) => ['COMPLETED', 'RELEASED'].includes(t.status)).map((t) => `<option value="${esc(t.id)}">${esc(t.title)}</option>`).join('')}</select></label><label>Версия<input class="input" name="version" placeholder="2026.11.28"></label><label>Среда<select class="input" name="environment"><option value="preview">preview</option><option value="production">production</option></select></label><label>Git SHA<input class="input" name="sha" required></label><label>URL<input class="input" name="url" type="url" required></label><label>PR URL<input class="input" name="prUrl" type="url"></label><label>Summary<textarea class="textarea" name="summary"></textarea></label><button class="btn btn-accent" type="submit">Зафиксировать RELEASED</button></form></aside>
  </div>`;
  renderShell(project, 'releases', body);
  $('#release-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      await api(`/api/projects/${project.id}/releases`, { method: 'POST', body: {
        taskId: f.taskId.value || undefined,
        version: f.version.value.trim(), environment: f.environment.value, sha: f.sha.value.trim(),
        url: f.url.value.trim(), prUrl: f.prUrl.value.trim(), summary: f.summary.value.trim(),
        releasedAt: new Date().toISOString(),
      } });
      toast('Релиз зафиксирован');
      const fresh = await refreshProjectData(project);
      renderReleases(fresh);
    } catch (err) { toast(err.message, true); }
  });
}

async function refreshProject(id) {
  const { project } = await api(`/api/projects/${id}`);
  S.project = project;
  S.projects = S.projects.map((p) => p.id === id ? { ...p, name: project.name, status: project.status, candidate_count: project.candidates.length } : p);
  renderNav();
  return project;
}

async function loadProjects() {
  const { projects } = await api('/api/projects');
  S.projects = projects;
  renderNav();
}

async function route() {
  const hash = location.hash || '#/';
  const m = hash.match(/^#\/p\/([^/]+)(?:\/([a-z-]+))?/);
  if (m) {
    try {
      const { project } = await api(`/api/projects/${m[1]}`);
      S.project = project;
      loadCompareView(project);
      if (!S.projects.length) {
        try { const list = await api('/api/projects'); S.projects = list.projects; } catch { /* sidebar can stay empty */ }
      }
      S.view = m[2] || 'templates';
      const query = new URLSearchParams((hash.split('?')[1] || ''));
      const fromUrl = query.get('compare');
      if (fromUrl) {
        S.compare = fromUrl.split(',').filter((id) => project.candidates.some((c) => c.id === id)).slice(0, 3);
        localStorage.setItem(`studio-compare-${project.id}`, JSON.stringify(S.compare));
      } else {
        const stored = localStorage.getItem(`studio-compare-${project.id}`);
        S.compare = stored ? JSON.parse(stored) : [];
        S.compare = S.compare.filter((id) => project.candidates.some((c) => c.id === id));
      }
      renderNav();
      if (project.kind === 'existing' && (S.view === 'inspector' || S.view === 'library' || S.view === 'composition')) {
        const handled = await engine.render(S.view, project);
        if (!handled) renderTemplates(project);
      }
      else if (S.view === 'brief') renderBrief(project);
      else if (S.view === 'compare') renderCompare(project);
      else if (S.view === 'lock') renderLock(project);
      else if (S.view === 'build') renderBuild(project);
      else if (S.view === 'tasks') renderTasks(project);
      else if (S.view === 'memory') renderMemory(project);
      else if (S.view === 'ai') renderAgent(project);
      else if (S.view === 'releases') renderReleases(project);
      else if (S.view === 'review') renderReview(project);
      else renderTemplates(project);
    } catch (err) {
      setMain(`<div class="empty-state"><h3>Проект не найден</h3><p>${esc(err.message)}</p><a class="btn btn-accent" href="#/">К проектам</a></div>`);
    }
    return;
  }
  try { await loadProjects(); renderProjects(); }
  catch (err) { setMain(`<div class="empty-state"><h3>Студия недоступна</h3><p>${esc(err.message)}</p></div>`); }
}

window.addEventListener('hashchange', route);
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

document.addEventListener('click', (e) => {
  if (e.target.closest('#new-project-btn')) {
    if (location.hash === '#/') {
      document.querySelector('#new-project-form textarea')?.focus();
    } else {
      location.hash = '#/';
      setTimeout(() => document.querySelector('#new-project-form textarea')?.focus(), 80);
    }
  }
});

route();
